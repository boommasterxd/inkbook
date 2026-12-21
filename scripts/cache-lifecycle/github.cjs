"use strict";

const { execFileSync } = require("node:child_process");
const { identifier, object } = require("./planner.cjs");
const fs = require("node:fs");
const os = require("node:os");
const { join } = require("node:path");

const MAX_RECEIPT_BYTES = 131072;
const GH_TIMEOUT_MS = 30000;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const GET = ["--method", "GET"];

class InventoryChangedError extends Error {}

/** @param {string[]} args @param {number} [maxBuffer] @returns {string} */
function invoke(args, maxBuffer = 16 * 1024 * 1024) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      timeout: GH_TIMEOUT_MS,
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error("GitHub cache API request failed; no unchecked deletion will be retried");
  }
}

/** @param {unknown} value @param {string} field @returns {unknown[]} */
function completeInventory(value, field) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PAGES) {
    throw new Error("Incomplete or oversized GitHub inventory");
  }
  const total = object(value[0]).total_count;
  if (
    typeof total !== "number" ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total > PAGE_SIZE * MAX_PAGES ||
    // GitHub caps filtered workflow run searches at 1,000 results.
    (field === "workflow_runs" && total >= 1000)
  ) {
    throw new Error(`Invalid or oversized GitHub inventory count for ${field}`);
  }
  const expectedPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (value.length !== expectedPages) {
    throw new InventoryChangedError(
      `GitHub inventory ${field}: expected ${expectedPages} pages, received ${value.length}`,
    );
  }
  /** @type {Set<number>} */
  const ids = new Set();
  return value.flatMap((raw, index) => {
    const page = object(raw);
    const rows = page[field];
    const expected = Math.min(PAGE_SIZE, total - index * PAGE_SIZE);
    const location = `GitHub inventory ${field}, page ${index + 1}`;
    if (!Array.isArray(rows)) {
      throw new Error(`${location}: missing row array`);
    }
    if (page.total_count !== total) {
      throw new InventoryChangedError(`${location}: total count differs from the first page`);
    }
    if (rows.length !== expected) {
      throw new InventoryChangedError(
        `${location}: expected ${expected} rows, received ${rows.length}`,
      );
    }
    for (const row of rows) {
      const id = identifier(object(row).id);
      if (ids.has(id)) {
        throw new InventoryChangedError(`${location}: duplicate identifier`);
      }
      ids.add(id);
    }
    return rows;
  });
}

/** @param {() => unknown[]} read */
function readInventory(read) {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof InventoryChangedError)) {
      throw error;
    }
    process.stderr.write(`${error.message}; retrying the complete inventory once\n`);
  }
  return read();
}

/** @param {string} repository @param {typeof invoke} [execute] @returns {import('./types').Api} */
function createGhApi(repository, execute = invoke) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error("Invalid repository");
  }
  const base = `repos/${repository}/`;
  /** @param {string} path @param {string[]} flags @param {number} [maxBuffer] */
  const request = (path, flags, maxBuffer) => {
    if ((path !== base.slice(0, -1) && !path.startsWith(base)) || /[\r\n\0]/.test(path)) {
      throw new Error("API request outside target repository");
    }
    return execute(["api", "-H", "X-GitHub-Api-Version: 2026-03-10", ...flags, path], maxBuffer);
  };
  /** @type {import('./types').Api} */
  const api = {
    read: (path) => JSON.parse(request(path, GET)),
    list: (path, field) =>
      readInventory(() =>
        completeInventory(JSON.parse(request(path, [...GET, "--paginate", "--slurp"])), field),
      ),
    readJobLog: (jobId) =>
      request(`${base}actions/jobs/${identifier(jobId)}/logs`, GET, 4 * 1024 * 1024),
    remove: (id) => {
      request(`${base}actions/caches/${identifier(id)}`, ["--method", "DELETE"]);
    },
    readReceipts: (runId, attempt) => downloadReceipts(api, repository, runId, attempt),
  };
  return api;
}

/** @param {import('./types').Api} api @param {string} repository @param {number} runId @param {number} attempt */
function downloadReceipts(api, repository, runId, attempt) {
  const name = `cache-lifecycle-receipts-${identifier(attempt)}`;
  const artifacts = api
    .list(
      `repos/${repository}/actions/runs/${identifier(runId)}/artifacts?per_page=100`,
      "artifacts",
    )
    .map(object)
    .filter((item) => item.name === name);
  if (!artifacts.length) {
    return [];
  }
  if (
    artifacts.length !== 1 ||
    artifacts[0].expired !== false ||
    !Number.isSafeInteger(artifacts[0].size_in_bytes) ||
    Number(artifacts[0].size_in_bytes) > MAX_RECEIPT_BYTES
  ) {
    throw new Error("Invalid or ambiguous producer receipt artifact");
  }
  const directory = fs.mkdtempSync(join(os.tmpdir(), "cache-lifecycle-receipts-"));
  try {
    invoke([
      "run",
      "download",
      String(runId),
      "--name",
      name,
      "--dir",
      directory,
      "--repo",
      repository,
    ]);
    const file = join(directory, "replacements.json");
    if (fs.statSync(file).size > 65536) {
      throw new Error("Producer receipt exceeds size budget");
    }
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(value) || value.length > 20) {
      throw new Error("Invalid producer receipts");
    }
    return value;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { createGhApi };

"use strict";

const { identifier, object, run } = require("./planner.cjs");

/** @typedef {import('./types').Cache} Cache */
/** @typedef {import('./types').Options} Options */
/** @typedef {import('./types').Candidate} Candidate */
/** @typedef {{cache: Cache, sha: string, family: string}} Snapshot */

const MAX_PROOFS = 25;
const ANALYSIS_JOB = "Analyze (javascript-typescript)";
const ANALYSIS_STEP = "Perform CodeQL Analysis";
const UPLOAD = "Uploading TRAP cache to Actions cache with key ";

/** @param {Cache} cache @returns {Snapshot[]} */
function snapshots(cache) {
  // The provider key contains the cache schema, CLI version, extractor and commit.
  const identity = /^(?<family>codeql-trap-1-\d+\.\d+\.\d+-javascript)-(?<sha>[a-f0-9]{40})$/.exec(
    cache.key,
  );
  if (!identity?.groups || !cache.size_in_bytes) {
    return [];
  }
  const { family, sha } = identity.groups;
  return [{ cache, sha, family: JSON.stringify([family, cache.version]) }];
}

/** @param {Snapshot} snapshot @param {Options} options @param {string} base */
function successfulRun(snapshot, options, base) {
  const { defaultBranch, codeqlWorkflows, repository } = options.policy;
  const results = options.api.list(
    `${base}/actions/runs?head_sha=${snapshot.sha}&branch=${encodeURIComponent(defaultBranch)}&per_page=100`,
    "workflow_runs",
  );
  const [raw, duplicate] = results.map(object).filter((row) => {
    const path = typeof row.path === "string" && row.path.split("@")[0];
    return codeqlWorkflows.some((workflow) => workflow.name === row.name && workflow.path === path);
  });
  if (!raw || duplicate) {
    return null;
  }
  const source = run(raw);
  if (
    source.head_sha !== snapshot.sha ||
    source.head_branch !== defaultBranch ||
    source.event !== "dynamic" ||
    source.status !== "completed" ||
    source.conclusion !== "success" ||
    source.run_attempt !== 1 ||
    object(raw.repository).full_name !== repository ||
    object(raw.head_repository).full_name !== repository
  ) {
    return null;
  }
  return source;
}

/** @param {Record<string, unknown>[]} rows @param {string} name */
function successfulItem(rows, name) {
  const [item, duplicate] = rows.filter((row) => row.name === name);
  return item && !duplicate && item.status === "completed" && item.conclusion === "success"
    ? item
    : null;
}

/** @param {unknown} value */
function time(value) {
  return typeof value === "string" ? Date.parse(value) : NaN;
}

/** @param {string} log @param {Cache} cache @param {number} start @param {number} end */
function recordedUpload(log, cache, start, end) {
  const created = time(cache.created_at);
  const complete = `Sent ${cache.size_in_bytes} of ${cache.size_in_bytes} (100.0%), `;
  let matches = 0;
  let sent = 0;
  let uploading = false;
  for (const line of log.split("\n")) {
    const separator = line.indexOf(" ");
    const timestamp = time(line.slice(0, separator));
    if (!(start <= timestamp && timestamp < end + 1000)) {
      continue;
    }
    const message = line.slice(separator + 1).trimEnd();
    if (message.startsWith(UPLOAD)) {
      uploading = message === UPLOAD + cache.key;
      matches += Number(uploading);
    }
    if (!uploading) {
      continue;
    }
    if (message.startsWith("##[warning]") || message.startsWith("##[error]")) {
      return false;
    }
    if (timestamp <= created && message.startsWith(complete) && message.endsWith(" MBs/sec")) {
      sent++;
    }
  }
  return matches === 1 && sent === 1;
}

/** @param {Snapshot} snapshot @param {Options} options @param {string} base */
function provenSnapshot(snapshot, options, base) {
  const source = successfulRun(snapshot, options, base);
  if (!source) {
    return false;
  }
  const jobs = options.api.list(
    `${base}/actions/runs/${source.id}/attempts/${source.run_attempt}/jobs?per_page=100`,
    "jobs",
  );
  const job = successfulItem(jobs.map(object), ANALYSIS_JOB);
  if (
    !job ||
    job.run_id !== source.id ||
    job.run_attempt !== source.run_attempt ||
    job.head_sha !== snapshot.sha ||
    !Array.isArray(job.steps)
  ) {
    return false;
  }
  const step = successfulItem(job.steps.map(object), ANALYSIS_STEP);
  const start = time(step?.started_at);
  const end = time(step?.completed_at);
  const created = time(snapshot.cache.created_at);
  if (!(start <= end && start <= created && created < end + 1000)) {
    return false;
  }
  const log = options.api.readJobLog?.(identifier(job.id));
  return Boolean(log && recordedUpload(log, snapshot.cache, start, end));
}

/** @param {Cache[]} caches @param {Options} options @param {string} head @param {string} base
 * @returns {Candidate[]}
 */
function trapCandidates(caches, options, head, base) {
  if (!options.api.readJobLog) {
    return [];
  }
  const mainRef = `refs/heads/${options.policy.defaultBranch}`;
  /** @type {Map<string, number>} */
  const keys = new Map();
  const main = caches.filter((entry) => entry.ref === mainRef);
  for (const { key } of main) {
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  const entries = main.filter(({ key }) => keys.get(key) === 1).flatMap(snapshots);
  const current = new Map(
    entries.filter(({ sha }) => sha === head).map((snapshot) => [snapshot.family, snapshot]),
  );
  /** @type {Map<number, boolean>} */
  const proven = new Map();
  /** @param {Snapshot} snapshot */
  const verify = (snapshot) => {
    const { id } = snapshot.cache;
    if (!proven.has(id) && proven.size < MAX_PROOFS) {
      proven.set(id, provenSnapshot(snapshot, options, base));
    }
    return proven.get(id);
  };
  /** @type {Candidate[]} */
  const candidates = [];
  for (const previous of entries) {
    const replacement = current.get(previous.family);
    if (
      replacement &&
      previous.sha !== head &&
      time(previous.cache.created_at) < time(replacement.cache.created_at) &&
      verify(replacement) &&
      verify(previous)
    ) {
      candidates.push({
        cache: previous.cache,
        replacement: replacement.cache,
        requireUniqueKeys: true,
        reason: "superseded CodeQL TRAP snapshot",
      });
    }
  }
  return candidates;
}

module.exports = { trapCandidates };

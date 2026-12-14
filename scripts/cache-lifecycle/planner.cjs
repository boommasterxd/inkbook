"use strict";

/** @typedef {import('./types').Cache} Cache */
/** @typedef {import('./types').Policy} Policy */
/** @typedef {import('./types').Replacement} Replacement */
/** @typedef {import('./types').Run} Run */
/** @typedef {import('./types').Candidate} Candidate */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value */
function object(value) {
  if (!isRecord(value)) {
    throw new Error("Expected an object");
  }
  return value;
}

/** @param {unknown} value @returns {string} */
function text(value) {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\r\n\0]/.test(value)) {
    throw new Error("Expected a bounded nonempty string");
  }
  return value;
}

/** @param {unknown} value @returns {number} */
function identifier(value) {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error("Invalid GitHub identifier");
  }
  return Number(value);
}

/** @param {unknown} value */
function producerInputs(value) {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw new Error("Missing bounded producer inputs");
  }
  for (const input of value) {
    if (
      !/^[\w.-][\w./-]*$/.test(text(input)) ||
      text(input)
        .split("/")
        .some((part) => part === ".." || part === ".")
    ) {
      throw new Error("Invalid producer input path");
    }
  }
}

/** @param {unknown} value @returns {Policy} */
function policy(value) {
  validatePolicy(value);
  return value;
}

/** @param {unknown} value @returns {asserts value is Policy} */
function validatePolicy(value) {
  const settings = object(value);
  if (settings.schemaVersion !== 1 || !/^[\w.-]+\/[\w.-]+$/.test(text(settings.repository))) {
    throw new Error("Invalid lifecycle policy");
  }
  if (!/^[\w./-]+$/.test(text(settings.defaultBranch))) {
    throw new Error("Invalid default branch");
  }
  producerInputs(settings.producerInputs);
  for (const field of ["producerWorkflows", "codeqlWorkflows"]) {
    if (!Array.isArray(settings[field])) {
      throw new Error("Missing workflow allowlist");
    }
    for (const raw of settings[field]) {
      const workflow = object(raw);
      text(workflow.name);
      if (field === "producerWorkflows" || workflow.job !== undefined) {
        text(workflow.job);
      }
      if (
        !/^(?:\.github\/workflows\/[\w.-]+\.ya?ml|dynamic\/github-code-scanning\/codeql)$/.test(
          text(workflow.path),
        )
      ) {
        throw new Error("Invalid trusted workflow path");
      }
    }
  }
  const families = object(settings.families);
  for (const [name, prefix] of Object.entries(families)) {
    if (!/^[\w-]+$/.test(name) || !/^[\w.-]{4,}-$/.test(text(prefix))) {
      throw new Error("Unbounded cache family");
    }
  }
  if (!Array.isArray(settings.retiredPrefixes)) {
    throw new Error("Missing retired-prefix policy");
  }
  for (const raw of settings.retiredPrefixes) {
    const retired = object(raw);
    if (!/^[\w.-]{8,}-$/.test(text(retired.prefix)) || !families[text(retired.replacement)]) {
      throw new Error("Invalid retired namespace mapping");
    }
  }
}

/** @param {unknown} value @returns {Cache} */
function cache(value) {
  validateCache(value);
  return value;
}

/** @param {unknown} value @returns {asserts value is Cache} */
function validateCache(value) {
  const cacheEntry = object(value);
  identifier(cacheEntry.id);
  for (const field of ["key", "ref", "version"]) {
    text(cacheEntry[field]);
  }
  for (const field of ["created_at", "last_accessed_at"]) {
    if (!Number.isFinite(Date.parse(text(cacheEntry[field])))) {
      throw new Error("Invalid cache timestamp");
    }
  }
  if (!Number.isSafeInteger(cacheEntry.size_in_bytes) || Number(cacheEntry.size_in_bytes) < 0) {
    throw new Error("Invalid cache size");
  }
}

/** @param {unknown} value @returns {Run} */
function run(value) {
  validateRun(value);
  return value;
}

/** @param {unknown} value @returns {asserts value is Run} */
function validateRun(value) {
  const workflowRun = object(value);
  identifier(workflowRun.id);
  identifier(workflowRun.run_attempt);
  for (const field of ["name", "path", "head_branch", "event", "status"]) {
    text(workflowRun[field]);
  }
  if (!/^[a-f0-9]{40}$/.test(text(workflowRun.head_sha))) {
    throw new Error("Invalid workflow revision");
  }
  if (workflowRun.conclusion !== null) {
    text(workflowRun.conclusion);
  }
  if (workflowRun.pull_requests !== undefined) {
    if (!Array.isArray(workflowRun.pull_requests)) {
      throw new Error("Invalid pull requests");
    }
    for (const pull of workflowRun.pull_requests) {
      identifier(object(pull).number);
    }
  }
}

/** @param {Cache[]} caches @param {Replacement[]} receipts @param {Policy} rules @returns {Candidate[]} */
function replacements(caches, receipts, rules) {
  /** @type {Candidate[]} */
  const result = [];
  const seen = new Set();
  const protectedKeys = new Set(receipts.map((receipt) => receipt.key));
  for (const receipt of receipts) {
    const base = rules.families[text(receipt.family)];
    const prefix = text(receipt.prefix);
    if (
      !base ||
      !prefix.startsWith(base) ||
      prefix.length <= base.length + 3 ||
      !prefix.endsWith("-")
    ) {
      throw new Error("Replacement does not identify a concrete compatible family");
    }
    if (seen.has(receipt.family) || !text(receipt.key).startsWith(prefix)) {
      throw new Error("Invalid replacement identity");
    }
    seen.add(receipt.family);
    const matches = caches.filter(
      (cacheEntry) =>
        cacheEntry.ref === `refs/heads/${rules.defaultBranch}` && cacheEntry.key === receipt.key,
    );
    if (matches.length !== 1 || matches[0].size_in_bytes === 0) {
      continue;
    }
    const [replacement] = matches;
    for (const cacheEntry of caches) {
      if (
        protectedKeys.has(cacheEntry.key) ||
        cacheEntry.ref !== replacement.ref ||
        Date.parse(cacheEntry.created_at) >= Date.parse(replacement.created_at)
      ) {
        continue;
      }
      const obsolete =
        cacheEntry.version === replacement.version && cacheEntry.key.startsWith(prefix);
      const retired = rules.retiredPrefixes.some(
        (retiredPrefix) =>
          retiredPrefix.replacement === receipt.family &&
          cacheEntry.key.startsWith(retiredPrefix.prefix),
      );
      if (obsolete || retired) {
        result.push({
          cache: cacheEntry,
          replacement,
          reason: retired ? "retired namespace" : "superseded generation",
        });
      }
    }
  }
  return result;
}

/** @param {Cache} cacheEntry */
function codeqlIdentity(cacheEntry) {
  const match =
    /^(?<family>codeql-overlay-base-database-\d+-.+)-(?<sha>[a-f0-9]{40})-(?<runId>\d+)-(?<attempt>\d+)$/.exec(
      cacheEntry.key,
    );
  return match
    ? { family: match[1], sha: match[2], runId: Number(match[3]), attempt: Number(match[4]) }
    : null;
}

/** @param {Run} workflowRun @param {{name:string,path:string}[]} workflows */
function trustedRun(workflowRun, workflows) {
  return (
    workflowRun.status === "completed" &&
    workflowRun.conclusion === "success" &&
    workflows.some(
      (workflow) =>
        workflow.name === workflowRun.name && workflow.path === workflowRun.path.split("@")[0],
    )
  );
}

/** @param {Cache[]} caches @param {Run[]} runs @param {Policy} rules @param {string} head @returns {Candidate[]} */
function codeql(caches, runs, rules, head) {
  /** @type {Candidate[]} */
  const result = [];
  /** @type {Map<string, Cache>} */
  const latest = new Map();
  for (const replacement of caches) {
    const current = codeqlIdentity(replacement);
    if (
      !current ||
      current.sha !== head ||
      replacement.ref !== `refs/heads/${rules.defaultBranch}` ||
      !replacement.size_in_bytes
    ) {
      continue;
    }
    const proof = runs.find(
      (workflowRun) =>
        workflowRun.id === current.runId &&
        workflowRun.run_attempt === current.attempt &&
        workflowRun.head_sha === head &&
        workflowRun.head_branch === rules.defaultBranch,
    );
    if (!proof || !trustedRun(proof, rules.codeqlWorkflows)) {
      continue;
    }
    const identity = JSON.stringify([current.family, replacement.version]);
    const previous = latest.get(identity);
    if (!previous || Date.parse(previous.created_at) < Date.parse(replacement.created_at)) {
      latest.set(identity, replacement);
    }
  }
  for (const replacement of latest.values()) {
    const family = codeqlIdentity(replacement)?.family;
    for (const cacheEntry of caches) {
      const previous = codeqlIdentity(cacheEntry);
      if (
        previous?.family === family &&
        cacheEntry.ref === replacement.ref &&
        cacheEntry.version === replacement.version &&
        Date.parse(cacheEntry.created_at) < Date.parse(replacement.created_at) &&
        cacheEntry.id !== replacement.id
      ) {
        result.push({ cache: cacheEntry, replacement, reason: "superseded CodeQL snapshot" });
      }
    }
  }
  return result;
}

module.exports = {
  object,
  text,
  identifier,
  policy,
  cache,
  run,
  replacements,
  codeqlIdentity,
  codeql,
};

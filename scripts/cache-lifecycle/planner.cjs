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

/** @param {unknown} value @returns {Record<string, unknown>} */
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
  const candidate = object(value);
  assertPolicy(candidate);
  return candidate;
}

/** @param {Record<string, unknown>} p @returns {asserts p is Record<string, unknown> & Policy} */
function assertPolicy(p) {
  if (p.schemaVersion !== 1 || !/^[\w.-]+\/[\w.-]+$/.test(text(p.repository))) {
    throw new Error("Invalid lifecycle policy");
  }
  if (!/^[\w./-]+$/.test(text(p.defaultBranch))) {
    throw new Error("Invalid default branch");
  }
  producerInputs(p.producerInputs);
  for (const field of ["producerWorkflows", "codeqlWorkflows"]) {
    if (!Array.isArray(p[field])) {
      throw new Error("Missing workflow allowlist");
    }
    for (const raw of p[field]) {
      const w = object(raw);
      text(w.name);
      if (field === "producerWorkflows") {
        text(w.job);
      }
      if (
        !/^(?:\.github\/workflows\/[\w.-]+\.ya?ml|dynamic\/github-code-scanning\/codeql)$/.test(
          text(w.path),
        )
      ) {
        throw new Error("Invalid trusted workflow path");
      }
    }
  }
  const families = object(p.families);
  for (const [name, prefix] of Object.entries(families)) {
    if (!/^[\w-]+$/.test(name) || !/^[\w.-]{4,}-$/.test(text(prefix))) {
      throw new Error("Unbounded cache family");
    }
  }
  if (!Array.isArray(p.retiredPrefixes)) {
    throw new Error("Missing retired-prefix policy");
  }
  for (const raw of p.retiredPrefixes) {
    const retired = object(raw);
    if (!/^[\w.-]{8,}-$/.test(text(retired.prefix)) || !families[text(retired.replacement)]) {
      throw new Error("Invalid retired namespace mapping");
    }
  }
}

/** @param {unknown} value @returns {Cache} */
function cache(value) {
  const c = object(value);
  const id = identifier(c.id);
  const key = text(c.key),
    ref = text(c.ref),
    version = text(c.version);
  for (const field of ["created_at", "last_accessed_at"]) {
    if (!Number.isFinite(Date.parse(text(c[field])))) {
      throw new Error("Invalid cache timestamp");
    }
  }
  if (!Number.isSafeInteger(c.size_in_bytes) || Number(c.size_in_bytes) < 0) {
    throw new Error("Invalid cache size");
  }
  return {
    id,
    key,
    ref,
    version,
    created_at: text(c.created_at),
    last_accessed_at: text(c.last_accessed_at),
    size_in_bytes: Number(c.size_in_bytes),
  };
}

/** @param {unknown} value @returns {Run} */
function run(value) {
  const r = object(value);
  const head_sha = text(r.head_sha);
  if (!/^[a-f0-9]{40}$/.test(head_sha)) {
    throw new Error("Invalid workflow revision");
  }
  if (r.pull_requests != null && !Array.isArray(r.pull_requests)) {
    throw new Error("Invalid workflow pull requests");
  }
  return {
    id: identifier(r.id),
    run_attempt: identifier(r.run_attempt),
    head_sha,
    name: text(r.name),
    path: text(r.path),
    head_branch: text(r.head_branch),
    event: text(r.event),
    status: text(r.status),
    conclusion: r.conclusion === null ? null : text(r.conclusion),
    pull_requests: (r.pull_requests ?? []).map((item) => ({
      number: identifier(object(item).number),
    })),
  };
}

/** @param {Cache[]} caches @param {Replacement[]} receipts @param {Policy} rules @returns {Candidate[]} */
function replacements(caches, receipts, rules) {
  /** @type {Candidate[]} */
  const result = [];
  const seen = new Set();
  const protectedKeys = new Set(receipts.map((r) => r.key));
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
      (c) => c.ref === `refs/heads/${rules.defaultBranch}` && c.key === receipt.key,
    );
    if (matches.length !== 1 || matches[0].size_in_bytes === 0) {
      continue;
    }
    const [replacement] = matches;
    for (const c of caches) {
      if (
        protectedKeys.has(c.key) ||
        c.ref !== replacement.ref ||
        Date.parse(c.created_at) >= Date.parse(replacement.created_at)
      ) {
        continue;
      }
      const obsolete = c.version === replacement.version && c.key.startsWith(prefix);
      const retired = rules.retiredPrefixes.some(
        (r) => r.replacement === receipt.family && c.key.startsWith(r.prefix),
      );
      if (obsolete || retired) {
        result.push({
          cache: c,
          replacement,
          reason: retired ? "retired namespace" : "superseded generation",
        });
      }
    }
  }
  return result;
}

/** @param {Cache} c */
function codeqlIdentity(c) {
  const m =
    /^(?<prefix>codeql-overlay-base-database-\d+-.+)-(?<revision>[a-f0-9]{40})-(?<run>\d+)-(?<attempt>\d+)$/.exec(
      c.key,
    );
  return m ? { family: m[1], sha: m[2], runId: Number(m[3]), attempt: Number(m[4]) } : null;
}

/** @param {Run} r @param {{name:string,path:string}[]} workflows */
function trustedRun(r, workflows) {
  return (
    r.status === "completed" &&
    r.conclusion === "success" &&
    workflows.some((w) => w.name === r.name && w.path === r.path.split("@")[0])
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
      (r) =>
        r.id === current.runId &&
        r.run_attempt === current.attempt &&
        r.head_sha === head &&
        r.head_branch === rules.defaultBranch,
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
    for (const c of caches) {
      const previous = codeqlIdentity(c);
      if (
        previous?.family === family &&
        c.ref === replacement.ref &&
        c.version === replacement.version &&
        Date.parse(c.created_at) < Date.parse(replacement.created_at) &&
        c.id !== replacement.id
      ) {
        result.push({ cache: c, replacement, reason: "superseded CodeQL snapshot" });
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

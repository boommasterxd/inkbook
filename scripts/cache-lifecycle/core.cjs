"use strict";

const { trapCandidates } = require("./codeql-trap.cjs");
const {
  cache: parseCache,
  codeql,
  codeqlIdentity,
  identifier,
  object,
  policy,
  replacements,
  run,
  text,
} = require("./planner.cjs");
const { recoverReceipts } = require("./recovery.cjs");
/** @typedef {import('./types').Options} Options */
/** @typedef {import('./types').Api} Api */
/** @typedef {import('./types').Policy} Policy */
/** @typedef {import('./types').Cache} Cache */
/** @typedef {import('./types').Candidate} Candidate */

/** @param {Api} api @param {string} base */
function inventory(api, base) {
  return api.list(`${base}/actions/caches?per_page=100`, "actions_caches").map(parseCache);
}

/** @param {Api} api @param {string} base @param {number} self */
function activeRuns(api, base, self) {
  const active = ["queued", "in_progress", "waiting", "requested", "pending"].flatMap((status) =>
    api.list(`${base}/actions/runs?status=${status}&per_page=100`, "workflow_runs").map(run),
  );
  if (new Set(active.map(({ id }) => id)).size !== active.length) {
    throw new Error("Workflow changed status during GitHub inventory; no caches deleted");
  }
  return active.filter((workflowRun) => workflowRun.id !== self);
}

/** @param {Options} options @param {Policy} rules @param {string} base */
function context(options, rules, base) {
  const meta = object(options.api.read(base));
  if (
    meta.full_name !== rules.repository ||
    meta.default_branch !== rules.defaultBranch ||
    options.repository !== rules.repository
  ) {
    throw new Error("Repository/default-branch identity mismatch");
  }
  const ref = object(
    options.api.read(`${base}/git/ref/heads/${encodeURIComponent(rules.defaultBranch)}`),
  );
  const head = text(object(ref.object).sha);
  if (options.checkoutSha !== head) {
    throw new Error("Cleanup must execute the current trusted default-branch checkout");
  }
  if (["push", "workflow_dispatch"].includes(options.eventName)) {
    return { head, producer: producerContext(options, rules, base, head) };
  }
  if (options.eventName !== "workflow_run" || options.event.action !== "completed") {
    throw new Error("Unsupported cleanup event");
  }
  const eventRun = object(options.event.workflow_run);
  const triggering = run(options.api.read(`${base}/actions/runs/${identifier(eventRun.id)}`));
  if (triggering.status !== "completed") {
    throw new Error("Triggering run is still active");
  }
  return { head, producer: null };
}

/** @param {Options} options @param {Policy} rules @param {string} base @param {string} head */
function producerContext(options, rules, base, head) {
  const source = run(options.api.read(`${base}/actions/runs/${identifier(options.runId)}`));
  const producer = rules.producerWorkflows.find(
    (workflow) => workflow.name === source.name && workflow.path === source.path.split("@")[0],
  );
  if (
    options.ref !== `refs/heads/${rules.defaultBranch}` ||
    options.sha !== head ||
    !producer ||
    producer.name !== options.workflow ||
    source.head_sha !== head ||
    source.head_branch !== rules.defaultBranch ||
    source.event !== options.eventName
  ) {
    throw new Error("Untrusted producer context");
  }
  const jobs = options.api
    .list(
      `${base}/actions/runs/${options.runId}/attempts/${source.run_attempt}/jobs?per_page=100`,
      "jobs",
    )
    .map(object);
  const [job, duplicate] = jobs.filter((item) => item.name === producer.job);
  if (!job || duplicate || job.conclusion !== "success" || job.status !== "completed") {
    throw new Error("Successful producer job has not been confirmed");
  }
  return job;
}

/** Native saves can be skipped or lose a race. Check the completed job's time window.
 * @param {Cache[]} caches @param {Options} options @param {Policy} rules
 * @param {Record<string, unknown>} job
 */
function createdReplacement(caches, options, rules, job) {
  replacements([], options.replacements, rules);
  const start = Date.parse(text(job.started_at));
  const end = Date.parse(text(job.completed_at));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new Error("Invalid producer job timestamps");
  }
  return options.replacements.some(({ key }) => {
    const matches = caches.filter(
      (entry) => entry.ref === `refs/heads/${rules.defaultBranch}` && entry.key === key,
    );
    if (matches.length !== 1 || !matches[0].size_in_bytes) {
      return false;
    }
    const created = Date.parse(matches[0].created_at);
    // Job timestamps have second precision, cache entries can include fractions.
    return created >= start && created < end + 1000;
  });
}

/** @param {Api} api @param {string} base @param {number} number */
function pullRequest(api, base, number) {
  const value = object(api.read(`${base}/pulls/${identifier(number)}`));
  if (value.state !== "open" && value.state !== "closed") {
    throw new Error("Unknown PR state");
  }
  const head = object(value.head);
  return { state: value.state, sha: text(head.sha), branch: text(head.ref) };
}

/** @param {Cache[]} caches @param {Api} api @param {string} base @param {import('./types').Run[]} active */
function closedPullRequests(caches, api, base, active) {
  /** @type {Candidate[]} */
  const result = [];
  const numbers = new Set(
    caches
      .map(
        (cacheEntry) =>
          /^refs\/pull\/(?<pullNumber>\d+)\/(?:merge|head)$/.exec(cacheEntry.ref)?.[1],
      )
      .filter(Boolean),
  );
  if (numbers.size > 100) {
    throw new Error("Too many PR identities to verify in one bounded cleanup");
  }
  for (const raw of numbers) {
    const number = Number(raw);
    const pr = pullRequest(api, base, number);
    const busy = active.some(
      (workflowRun) =>
        workflowRun.head_sha === pr.sha ||
        workflowRun.head_branch === pr.branch ||
        workflowRun.pull_requests?.some((pull) => pull.number === number),
    );
    if (pr.state !== "closed" || busy) {
      continue;
    }
    for (const cache of caches.filter((cacheEntry) =>
      [`refs/pull/${number}/merge`, `refs/pull/${number}/head`].includes(cacheEntry.ref),
    )) {
      result.push({ cache, reason: "closed PR without active runs" });
    }
  }
  return result;
}

/** @param {Cache[]} caches @param {Options} options @param {string} head @param {string} base */
function codeqlProofs(caches, options, head, base) {
  const ids = new Set(
    caches
      .filter(
        (cacheEntry) =>
          cacheEntry.ref === `refs/heads/${options.policy.defaultBranch}` &&
          cacheEntry.size_in_bytes > 0,
      )
      .map(codeqlIdentity)
      .filter((identity) => identity?.sha === head)
      .map((identity) => identity?.runId),
  );
  if (ids.size > 25) {
    throw new Error("Too many CodeQL proofs");
  }
  return [...ids].map((id) => run(options.api.read(`${base}/actions/runs/${identifier(id)}`)));
}

/** @param {Cache[]} fresh @param {Cache} expected @param {boolean} [uniqueKey] */
function findUnchangedCache(fresh, expected, uniqueKey) {
  const current = fresh.find((entry) => entry.id === expected.id);
  if (
    !current ||
    current.key !== expected.key ||
    current.ref !== expected.ref ||
    current.version !== expected.version ||
    current.created_at !== expected.created_at ||
    current.size_in_bytes !== expected.size_in_bytes
  ) {
    return null;
  }
  const ambiguous =
    uniqueKey &&
    fresh.some(
      (entry) => entry.id !== current.id && entry.key === current.key && entry.ref === current.ref,
    );
  return ambiguous ? null : current;
}

/** @param {Candidate} candidate @param {Cache[]} fresh @param {Options} options @param {string} base @param {import('./types').Run[]} running */
function stillValid(candidate, fresh, options, base, running) {
  const { cache, replacement, requireUniqueKeys } = candidate;
  const current = findUnchangedCache(fresh, cache, requireUniqueKeys);
  if (!current || current.last_accessed_at !== cache.last_accessed_at) {
    return false;
  }
  if (replacement) {
    return Boolean(findUnchangedCache(fresh, replacement, requireUniqueKeys));
  }
  const number = Number(/^refs\/pull\/(?<pullNumber>\d+)\//.exec(current.ref)?.[1]);
  const pr = pullRequest(options.api, base, number);
  return (
    pr.state === "closed" &&
    !running.some(
      (workflowRun) =>
        workflowRun.head_sha === pr.sha ||
        workflowRun.head_branch === pr.branch ||
        workflowRun.pull_requests?.some((pull) => pull.number === number),
    )
  );
}

/** Only rule out impossible deletions. A match never authorizes one.
 * @param {Cache[]} caches @param {Policy} rules
 */
function mayNeedCleanup(caches, rules) {
  const main = caches.filter((entry) => entry.ref === `refs/heads/${rules.defaultBranch}`);
  if (caches.some((entry) => /^refs\/pull\/\d+\/(?:merge|head)$/.test(entry.ref))) {
    return true;
  }
  if (main.length < 2) {
    return false;
  }
  if (
    rules.retiredPrefixes.some(({ prefix }) => main.some((entry) => entry.key.startsWith(prefix)))
  ) {
    return true;
  }
  if (main.filter((entry) => entry.key.startsWith("codeql-")).length > 1) {
    return true;
  }
  return Object.values(rules.families).some(
    (prefix) => main.filter((entry) => entry.key.startsWith(prefix)).length > 1,
  );
}

/** @param {Options} options */
function runLifecycle(options) {
  const rules = policy(options.policy);
  const base = `repos/${rules.repository}`;
  const { head, producer } = context(options, rules, base);
  const caches = inventory(options.api, base);
  if (
    producer
      ? !createdReplacement(caches, options, rules, producer)
      : !mayNeedCleanup(caches, rules)
  ) {
    return {
      dryRun: Boolean(options.dryRun),
      deleted: [],
      deferred: 0,
      activeRuns: null,
      quietRunIds: [],
      remainingCount: caches.length,
      remainingBytes: caches.reduce((sum, entry) => sum + entry.size_in_bytes, 0),
    };
  }
  const active = activeRuns(options.api, base, options.runId);
  const candidates = closedPullRequests(caches, options.api, base, active);
  let receipts = producer ? options.replacements : [];
  if (!producer && options.eventName === "workflow_run") {
    receipts = recoverReceipts(options, rules, base, head);
  }
  candidates.push(...replacements(caches, receipts, rules));
  candidates.push(...codeql(caches, codeqlProofs(caches, options, head, base), rules, head));
  if (!active.length) {
    candidates.push(...trapCandidates(caches, options, head, base));
  }
  const unique = [
    ...new Map(candidates.map((candidate) => [candidate.cache.id, candidate])).values(),
  ];
  if (unique.length > 100) {
    throw new Error("Cleanup deletion budget exceeded; no caches deleted");
  }
  const fresh = inventory(options.api, base);
  const latest = object(
    options.api.read(`${base}/git/ref/heads/${encodeURIComponent(rules.defaultBranch)}`),
  );
  if (object(latest.object).sha !== head) {
    throw new Error("Default branch changed during planning; no caches deleted");
  }
  const running = activeRuns(options.api, base, options.runId);
  const eligible = unique.filter(
    (candidate) =>
      (!candidate.replacement || !running.length) &&
      stillValid(candidate, fresh, options, base, running),
  );
  const deleted = [];
  for (const candidate of eligible) {
    if (!options.dryRun) {
      options.api.remove(candidate.cache.id);
    }
    deleted.push({
      id: candidate.cache.id,
      bytes: candidate.cache.size_in_bytes,
      reason: candidate.reason,
    });
  }
  const remaining = inventory(options.api, base);
  if (
    !options.dryRun &&
    deleted.some((deletedCache) =>
      remaining.some((remainingCache) => remainingCache.id === deletedCache.id),
    )
  ) {
    throw new Error("Cache deletion readback failed");
  }
  return {
    dryRun: Boolean(options.dryRun),
    deleted,
    deferred: unique.length - eligible.length,
    activeRuns: running.length,
    remainingCount: remaining.length,
    remainingBytes: remaining.reduce((sum, cacheEntry) => sum + cacheEntry.size_in_bytes, 0),
  };
}

module.exports = { runLifecycle };

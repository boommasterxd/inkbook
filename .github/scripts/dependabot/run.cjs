"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { eligible } = require("./policy.cjs");

/** @param {string} path @param {string[]} args */
function api(path, args = []) {
  return JSON.parse(
    execFileSync("gh", ["api", path, ...args], {
      timeout: 20000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
}

/** @param {string} path */
function list(path) {
  const rows = api(path + "?per_page=100");
  if (!Array.isArray(rows) || rows.length >= 100) {
    throw new Error("Ambiguous inventory");
  }
  return rows;
}

/** @param {string} repo @param {string} tag */
function tagCommit(repo, tag) {
  const ref = api("repos/" + repo + "/git/ref/tags/v" + tag);
  if (ref.ref !== "refs/tags/v" + tag) {
    return "";
  }
  const target =
    ref.object.type === "tag"
      ? api("repos/" + repo + "/git/tags/" + ref.object.sha).object
      : ref.object;
  return target.type === "commit" ? target.sha : "";
}

/** @param {string} base @param {number} number */
function untouched(base, number) {
  const issue = base + "/issues/" + number;
  const pull = base + "/pulls/" + number;
  return [pull + "/reviews", pull + "/comments", issue + "/comments", issue + "/reactions"].every(
    (path) => list(path).length === 0,
  );
}

/** @param {string} base @param {number} number @param {string} sha */
function signedMessage(base, number, sha) {
  const commits = list(base + "/pulls/" + number + "/commits");
  const [entry] = commits;
  if (
    commits.length !== 1 ||
    entry.sha !== sha ||
    entry.author?.id !== 49699333 ||
    entry.committer?.login !== "web-flow" ||
    entry.commit.verification.verified !== true ||
    entry.commit.verification.reason !== "valid" ||
    entry.parents.length !== 1
  ) {
    return "";
  }
  return entry.commit.message;
}

/** @param {string} repository @param {ReturnType<typeof api>} run @param {ReturnType<typeof api>} pr */
function current(repository, run, pr) {
  const [link] = run.pull_requests;
  return (
    pr.state === "open" &&
    pr.draft === false &&
    pr.user.type === "Bot" &&
    pr.user.id === 49699333 &&
    pr.user.login === "dependabot[bot]" &&
    pr.head.repo.full_name === repository &&
    pr.head.repo.fork === false &&
    pr.base.repo.full_name === repository &&
    pr.base.ref === "main" &&
    pr.base.sha === link.base.sha &&
    pr.head.ref === run.head_branch &&
    pr.head.sha === run.head_sha &&
    pr.head.sha === link.head.sha &&
    pr.commits === 1 &&
    !pr.auto_merge
  );
}

/** @param {import('./policy.cjs').Policy} policy @param {ReturnType<typeof api>} run */
function inspect(policy, run) {
  const { repository } = policy;
  if (
    run.path !== policy.ci ||
    run.event !== "pull_request" ||
    run.conclusion !== "success" ||
    run.head_repository.full_name !== repository ||
    run.actor.id !== 49699333 ||
    run.pull_requests.length !== 1 ||
    !/^[a-f0-9]{40}$/.test(run.head_sha)
  ) {
    return null;
  }
  const base = "repos/" + repository;
  const [{ number }] = run.pull_requests;
  if (!Number.isSafeInteger(number)) {
    return null;
  }
  const path = base + "/pulls/" + number;
  const pr = api(path);
  if (pr.base.sha !== process.env.GITHUB_SHA || !current(repository, run, pr)) {
    return null;
  }
  const message = signedMessage(base, number, run.head_sha);
  const files = list(path + "/files");
  if (
    !message ||
    files.length !== pr.changed_files ||
    !eligible(policy, run.head_branch, message, files, (repo, tag) => tagCommit(repo, tag))
  ) {
    return null;
  }
  const { producerInputs } = require("../../../scripts/cache-lifecycle/policy.json");
  const warm = files.some((file) => producerInputs.includes(file.filename));
  return { base, path, number, warm };
}

/** @param {string} base @param {string[]} required */
function protectedBranch(base, required) {
  const rules = list(base + "/rules/branches/main");
  const checks = rules.filter((rule) => rule.type === "required_status_checks");
  const contexts = checks.flatMap((rule) => rule.parameters.required_status_checks);
  return (
    rules.some((rule) => rule.type === "pull_request") &&
    checks.some((rule) => rule.parameters.strict_required_status_checks_policy === true) &&
    required.length > 0 &&
    contexts.length === required.length &&
    required.every((name) => contexts.some((item) => item.context === name))
  );
}

/** @param {string} base @param {string} sha @param {import('./policy.cjs').Policy} policy */
function successfulChecks(base, sha, policy) {
  const page = api(base + "/commits/" + sha + "/check-runs?per_page=100&filter=latest");
  if (page.total_count !== page.check_runs.length) {
    return false;
  }
  return policy.required.every((name) => {
    const matches = page.check_runs.filter(
      /** @param {{name:string}} check */ (check) => check.name === name,
    );
    const [check] = matches;
    return (
      matches.length === 1 &&
      check.head_sha === sha &&
      check.status === "completed" &&
      check.app?.slug === "github-actions" &&
      (check.conclusion === "success" ||
        (name === "Validate PR Title" &&
          policy.skipTitle === true &&
          check.conclusion === "skipped"))
    );
  });
}

/** @param {import('./policy.cjs').Policy} policy @param {ReturnType<typeof api>} run */
function merge(policy, run) {
  const target = inspect(policy, run);
  if (!target) {
    return;
  }
  const { base, number, path } = target;
  if (
    !protectedBranch(base, policy.required) ||
    !successfulChecks(base, run.head_sha, policy) ||
    !untouched(base, number)
  ) {
    return;
  }
  const pr = api(path);
  if (
    !current(policy.repository, run, pr) ||
    pr.mergeable_state !== "clean" ||
    pr.mergeable !== true ||
    pr.requested_reviewers.length ||
    pr.requested_teams.length ||
    api(base + "/git/ref/heads/main").object.sha !== pr.base.sha
  ) {
    return;
  }
  const result = api(path + "/merge", [
    "-X",
    "PUT",
    "-f",
    "merge_method=squash",
    "-f",
    "sha=" + run.head_sha,
  ]);
  if (
    result.merged !== true ||
    !/^[a-f0-9]{40}$/.test(result.sha) ||
    api(path).merge_commit_sha !== result.sha
  ) {
    throw new Error("Squash merge not confirmed");
  }
  process.stdout.write(`merged=true\nwarm=${target.warm}\n`);
  console.error("Verified protected squash of #" + number);
}

function main() {
  const { env } = process;
  const policy = JSON.parse(fs.readFileSync(".github/dependabot-policy.json", "utf8"));
  if (
    env.GITHUB_EVENT_NAME !== "workflow_run" ||
    env.GITHUB_REPOSITORY !== policy.repository ||
    env.GITHUB_REF !== "refs/heads/main"
  ) {
    throw new Error("Unexpected execution context");
  }
  const { workflow_run: run } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!Number.isSafeInteger(run.id)) {
    throw new Error("Missing workflow run identity");
  }
  const latest = api("repos/" + policy.repository + "/actions/runs/" + run.id);
  if (
    latest.status !== "completed" ||
    latest.run_attempt !== run.run_attempt ||
    latest.head_sha !== run.head_sha ||
    latest.path !== policy.ci ||
    latest.conclusion !== "success" ||
    latest.event !== "pull_request"
  ) {
    return;
  }
  if (process.argv[2] === "inspect") {
    const target = inspect(policy, run);
    if (!target) {
      console.error("Deferred to dependency review");
      return;
    }
    process.stdout.write("eligible=true\n");
    return;
  }
  if (process.argv[2] !== "merge") {
    throw new Error("Unknown mode");
  }
  merge(policy, run);
}

module.exports = { current };
if (require.main === module) {
  main();
}

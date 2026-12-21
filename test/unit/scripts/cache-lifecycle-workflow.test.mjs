import { describe, expect, it, vi } from "vitest";

import { createGhApi } from "../../../scripts/cache-lifecycle/github.cjs";
import policy from "../../../scripts/cache-lifecycle/policy.json" with { type: "json" };
import { readFileSync } from "node:fs";
import { runLifecycle } from "../../../scripts/cache-lifecycle/core.cjs";
import { workflowCondition } from "./workflow-condition-fixture.mjs";

const warm = readFileSync(
  new URL("../../../.github/workflows/dependency-cache.yml", import.meta.url),
  "utf8",
);
const metadata = readFileSync(
  new URL("../../../.github/workflows/cache-lifecycle.yml", import.meta.url),
  "utf8",
);
const [, cleanup] = warm.split("\n  cleanup:\n");

function lifecycleFixture() {
  const sha = "a".repeat(40);
  const prefix = "npm-v1-Linux-X64-";
  const key = prefix + "new";
  const ref = "refs/heads/main";
  const started_at = "2026-01-01T00:00:00Z";
  const completed_at = "2026-01-01T00:00:10Z";
  const [producer] = policy.producerWorkflows;
  const run = {
    ...producer,
    id: 1,
    run_attempt: 1,
    head_sha: sha,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
  };
  const job = { ...run, name: producer.job, started_at, completed_at };
  const entry = {
    id: 1,
    key,
    ref,
    version: "v1",
    size_in_bytes: 10,
    created_at: "2026-01-01T00:00:10.500Z",
    last_accessed_at: completed_at,
  };
  const caches = [
    entry,
    { ...entry, id: 2, key: prefix + "old", created_at: started_at },
    { ...entry, id: 3, ref: "refs/pull/42/merge" },
  ];
  const active = [];
  const api = {
    read(path) {
      if (path.endsWith("/main")) {
        return { object: { sha } };
      }
      if (path.endsWith("/runs/1")) {
        return run;
      }
      if (path.endsWith("/pulls/42")) {
        return { state: "closed", head: { sha, ref: "feature" } };
      }
      if (path.includes("/runs?")) {
        return { workflow_runs: [] };
      }
      return { full_name: policy.repository, default_branch: "main" };
    },
    list(path, field) {
      if (field === "jobs") {
        return [job];
      }
      if (field === "actions_caches") {
        return caches;
      }
      return path.includes("status=in_progress") ? active : [];
    },
  };
  const options = {
    policy,
    repository: policy.repository,
    sha,
    checkoutSha: sha,
    ref,
    api,
    dryRun: true,
    workflow: producer.name,
    eventName: "push",
    runId: run.id,
    replacements: [{ family: "npm", key, prefix }],
  };
  return { options, entry, active, run };
}

describe("cache inventory reads", () => {
  it("restarts the complete inventory after an inconsistent row count", () => {
    const changed = JSON.stringify([{ total_count: 1, actions_caches: [] }]);
    const complete = JSON.stringify([{ total_count: 1, actions_caches: [{ id: 1 }] }]);
    const execute = vi.fn().mockReturnValueOnce(changed).mockReturnValueOnce(complete);
    const api = createGhApi(policy.repository, execute);
    const path = `repos/${policy.repository}/actions/caches?per_page=100`;

    expect(api.list(path, "actions_caches")).toEqual([{ id: 1 }]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
    expect(execute.mock.calls[0][0]).toEqual([
      "api",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "--method",
      "GET",
      "--paginate",
      "--slurp",
      path,
    ]);
  });

  it("blocks deletion when the pre-delete inventory stays inconsistent", () => {
    const { options } = lifecycleFixture();
    const fixtureList = options.api.list.bind(options.api);
    const caches = fixtureList("", "actions_caches");
    const complete = JSON.stringify([{ total_count: caches.length, actions_caches: caches }]);
    const changed = JSON.stringify([{ total_count: caches.length, actions_caches: [] }]);
    const execute = vi.fn().mockReturnValueOnce(complete).mockReturnValue(changed);
    const api = createGhApi(policy.repository, execute);
    options.api.list = (path, field) =>
      field === "actions_caches" ? api.list(path, field) : fixtureList(path, field);
    options.api.remove = api.remove.bind(api);
    options.dryRun = false;

    expect(() => runLifecycle(options)).toThrow(
      "GitHub inventory actions_caches, page 1: expected 3 rows, received 0",
    );
    expect(execute).toHaveBeenCalledTimes(3);
    expect(execute.mock.calls.every(([args]) => args.includes("GET"))).toBe(true);
  });
});

describe("cache lifecycle integration", () => {
  it("requires a fresh replacement before producer cleanup and revisits busy PRs on closure", () => {
    const { options, entry, active, run } = lifecycleFixture();
    const planned = () => runLifecycle(options).deleted.map(({ id }) => id);
    expect(planned()).toEqual([3, 2]);
    entry.size_in_bytes = 0;
    expect(planned()).toEqual([]);
    entry.size_in_bytes = 10;
    for (const date of ["2025-12-31T23:59:59Z", "2026-01-01T00:00:11Z"]) {
      entry.created_at = date;
      expect(planned()).toEqual([]);
    }
    options.eventName = "workflow_run";
    options.event = { action: "completed", workflow_run: { id: run.id } };
    options.runId = 2;
    options.replacements = [];
    active.push({ ...run, id: 3, status: "in_progress", conclusion: null });
    expect(planned()).toEqual([]);
    active.pop();
    expect(planned()).toEqual([3]);
  });

  it("admits dependency pruning only after successful trusted main production", () => {
    const condition = cleanup.match(/if: >-\n(?<condition>(?: {6}.+\n)+)/)?.[1].trim();
    expect(condition).toBeTruthy();
    const context = {
      needs: { warm: { result: "success", outputs: { saved: "true", replacements: "[{}]" } } },
      github: { ref: "refs/heads/main", event: { repository: { default_branch: "main" } } },
    };
    const { outputs } = context.needs.warm;
    expect(workflowCondition(condition, context)).toBe(true);
    for (const saved of ["", "false"]) {
      outputs.saved = saved;
      expect(workflowCondition(condition, context)).toBe(false);
    }
    outputs.saved = "true";
    for (const replacements of ["", "[]"]) {
      outputs.replacements = replacements;
      expect(workflowCondition(condition, context)).toBe(false);
    }
    outputs.replacements = "[{}]";
    for (const result of ["failure", "cancelled", "skipped"]) {
      context.needs.warm.result = result;
      expect(workflowCondition(condition, context)).toBe(false);
    }
    context.needs.warm.result = "success";
    context.github.ref = "refs/pull/42/merge";
    expect(workflowCondition(condition, context)).toBe(false);
    context.github.ref = "refs/heads/main";
    context.github.event.repository.default_branch = "other";
    expect(workflowCondition(condition, context)).toBe(false);
  });

  it("keeps privileged cleanup on trusted code without installation or cache writes", () => {
    for (const workflow of [cleanup, metadata]) {
      expect(workflow).toContain("ref: ${{ github.sha }}");
      expect(workflow).toContain("persist-credentials: false");
      expect(workflow).not.toContain("actions/setup-node");
      expect(workflow).toContain("group: cache-lifecycle\n      cancel-in-progress: false");
      expect(workflow).toContain("queue: max");
      expect(workflow).toContain("contents: read\n      actions: write");
      expect(workflow).toContain("      actions: write\n      pull-requests: read");
      expect(workflow).toContain("uses: ./scripts/cache-lifecycle");
      expect(workflow).toContain("CACHE_POLICY: scripts/cache-lifecycle/policy.json");
      expect(workflow).not.toMatch(/npm ci|actions\/cache|head_sha|pull_request.head/);
    }
    expect(warm.split("\njobs:\n")[0]).not.toContain("actions: write");
    expect(metadata.split("\njobs:\n")[0]).not.toContain("actions: write");
    const signal = readFileSync(
      new URL("../../../.github/workflows/pr-closed.yml", import.meta.url),
      "utf8",
    );
    expect(signal).toContain("pull_request:\n    types: [closed]");
    expect(signal).toContain("permissions: {}");
    expect(signal).not.toMatch(/uses:|secrets|github\.event|pull_request_target/);
    expect(metadata).not.toContain("pull_request_target");
    expect(metadata.split("\non:\n")[1].split("\npermissions:")[0].trim()).toBe(
      "workflow_run:\n    workflows: [PR closed]\n    types: [completed]",
    );
    expect(warm).toContain("steps.install.outputs.cache-hit != 'true'");
    expect(warm).toContain("steps.install.outputs.save-succeeded == 'true'");
    expect(warm).toContain("lookup-only: true");
    expect(warm).toContain("saved: ${{ steps.verify.outputs.cache-hit == 'true' }}");
  });
});

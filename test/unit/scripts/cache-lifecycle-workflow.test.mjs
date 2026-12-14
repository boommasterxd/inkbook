import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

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

describe("cache lifecycle integration", () => {
  it("admits dependency pruning only after successful trusted main production", () => {
    const condition = cleanup.match(/if: >-\n(?<condition>(?: {6}.+\n)+)/)?.[1].trim();
    expect(condition).toBeTruthy();
    const context = {
      needs: { warm: { result: "success", outputs: { all_hits: "false" } } },
      github: { ref: "refs/heads/main", event: { repository: { default_branch: "main" } } },
    };
    for (const [value, expected] of [
      ["true", false],
      ["", true],
      ["false", true],
    ]) {
      context.needs.warm.outputs.all_hits = value;
      expect(workflowCondition(condition, context)).toBe(expected);
    }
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
    for (const name of [
      "PR closed",
      "Dependabot auto-merge",
      "Warm dependency cache",
      "Commit Style Check",
      "Secret scan",
      "CodeQL",
    ]) {
      expect(metadata).toContain("      - " + name + "\n");
    }
    expect(metadata).toContain("types: [completed]");
    expect(metadata).not.toContain("      - CI\n");
    const downstream = readFileSync(
      new URL("../../../.github/workflows/dependabot-auto-merge.yml", import.meta.url),
      "utf8",
    );
    expect(downstream).toContain("workflows: [CI]\n    types: [completed]");
    expect(metadata).not.toContain("schedule:");
  });
});

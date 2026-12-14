import { afterEach, expect, it } from "vitest";
import { cleanupRepositories, commit, createRepository } from "./ci-selection-fixtures.mjs";
import {
  createExecutionSelection,
  qualityCommands,
  qualitySuite,
} from "../../../scripts/ci-execution-plan.mjs";

import { createCheckCommandPlan } from "../../../scripts/check-command-plan.mjs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { runQualityChecks } from "../../../scripts/ci-quality.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const npmEntry = "/npm-cli.js";
const testFile = "test/unit/domain/core.test.ts";

afterEach(cleanupRepositories);

function fixtureCommand(label, status) {
  return {
    label,
    command: process.execPath,
    args: [
      "-e",
      'require("node:fs").writeFileSync(process.argv[1], "done"); process.exitCode = Number(process.argv[2])',
      label,
      String(status),
    ],
  };
}

it.each([
  [7, 0],
  [0, 9],
  [7, 9],
])(
  "waits for both quality groups and blocks successors on exits %i and %i",
  async (lint, build) => {
    const { root: cwd } = await createRepository({ "input.txt": "fixture" });
    const commands = [
      fixtureCommand("lint", lint),
      fixtureCommand("build", build),
      fixtureCommand("test", 0),
    ];
    expect(await runQualityChecks(commands, { cwd, port: 0 })).toBe(lint || build);
    const files = await readdir(cwd);
    expect(files).toEqual(expect.arrayContaining(["lint", "build"]));
    expect(files).not.toContain("test");
  },
);

it.each(["full", "affected"])("partitions %s quality work without losing gates", async (mode) => {
  const commands = await qualityCommands({ mode, tests: [testFile] }, root, npmEntry, true);
  const checks = qualitySuite(commands, "static");
  const functional = qualitySuite(commands, "functional");
  expect(commands.map(({ label }) => label)).not.toContain("docs:check");
  const combined = [...checks, ...functional];
  expect(combined).toHaveLength(commands.length);
  expect(new Set(combined)).toEqual(new Set(commands));
  expect(functional.at(-1).label).toBe(mode === "full" ? "test" : "test (affected)");
  expect(checks.slice(-2).map(({ label }) => label)).toEqual(["build", "package:verify"]);
});

it("runs selected tests once with the native runner alongside build and package checks", async () => {
  const plan = { mode: "affected", tests: [testFile] };
  const commands = await qualityCommands(plan, root, npmEntry, true);

  expect(commands.map((command) => command.label)).toEqual(
    createCheckCommandPlan("ci:quality", [], npmEntry)
      .filter((command) => !["audit", "docs:check"].includes(command.label))
      .map((command) => (command.label === "test" ? "test (affected)" : command.label)),
  );
  const affected = commands.find((command) => command.label === "test (affected)");
  expect(affected.args.slice(1)).toEqual([testFile, "--", "run", testFile]);
  expect(affected.args[0]).toBe(join(root, "scripts", "run-validated-tests.mjs"));
  expect(commands.map(({ label }) => label)).toEqual(
    expect.arrayContaining(["build", "package:verify"]),
  );
});

it("keeps the unfiltered command for full fallback and skips only tests for proven no impact", async () => {
  const full = await qualityCommands({ mode: "full", tests: [testFile] }, root, npmEntry);
  const noImpact = await qualityCommands({ mode: "no-impact", tests: [] }, root, npmEntry);

  expect(full).toEqual(createCheckCommandPlan("ci:quality", [], npmEntry));
  expect(noImpact).toEqual(full.filter(({ label }) => label !== "test"));
  await expect(qualityCommands({ mode: "full", tests: [] }, root, npmEntry)).rejects.toThrow(
    "Unexpected empty Unit/Integration selection",
  );
});

it("rejects an incomplete, stale, or failed classifier result", async () => {
  const context = await createRepository({ [testFile]: "export const example = 1;" });
  await commit(context.root, { [testFile]: "export const example = 2;" });
  const expected = {
    EXPECTED_MODE: "affected",
    EXPECTED_SHARED: "false",
    EXPECTED_CADENCE: "false",
    EXPECTED_SELECTION: "success",
  };

  expect((await createExecutionSelection(context, expected)).tests).toEqual([testFile]);
  await expect(
    createExecutionSelection(context, { ...expected, EXPECTED_CADENCE: undefined }),
  ).rejects.toThrow("complete expected selection outputs");
  await expect(
    createExecutionSelection(context, { ...expected, EXPECTED_MODE: "no-impact" }),
  ).rejects.toThrow("Selection output mode changed");
  await expect(
    createExecutionSelection(context, { ...expected, EXPECTED_SELECTION: "failure" }),
  ).rejects.toThrow("Selection did not complete");
});

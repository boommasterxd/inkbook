import {
  collectPerformanceTestPlan,
  reportPerformanceViolations,
  runPerformanceRuns,
  selectPerformanceRuns,
} from "./performance-test-runner.mjs";
import {
  createExecutionSelection,
  qualityCommands,
  qualitySuite,
  selectedPerformancePlan,
} from "./ci-execution-plan.mjs";

import { dirname, join } from "node:path";
import { checkProjectRoot } from "./check-command-plan.mjs";
import { realpath } from "node:fs/promises";
import { runExclusiveChecks } from "./check-execution.mjs";
import { runQualityChecks } from "./ci-quality.mjs";

function validatedPlan() {
  return createExecutionSelection({
    root: checkProjectRoot,
    base: process.env["CI_BASE"],
    head: process.env["CI_HEAD"] || "HEAD",
    merge: process.env["CI_MERGE"],
    forceFull: process.env["CI_EVENT"] !== "pull_request",
  });
}

async function quality(plan, suite) {
  const npmEntry =
    process.env["npm_execpath"] ?? (await realpath(join(dirname(process.execPath), "npm")));
  const commands = await qualityCommands(
    plan,
    checkProjectRoot,
    npmEntry,
    process.env["EXPECTED_SELECTION"] === "success",
  );
  const run =
    suite === "quality" && plan.mode !== "no-impact" ? runExclusiveChecks : runQualityChecks;
  return run(qualitySuite(commands, suite), {
    cwd: checkProjectRoot,
  });
}

try {
  const [suite, ...extra] = process.argv.slice(2);
  if (!["quality", "static", "functional", "shared", "cadence"].includes(suite) || extra.length) {
    throw new Error("Unsupported CI suite.");
  }
  const plan = await validatedPlan();
  if (plan.mode === "docs") {
    throw new Error("Documentation plans must not start application checks.");
  }
  // Always verify exhaustive classification, even when only a subset will run.
  const manifest = await collectPerformanceTestPlan();
  if (["quality", "static", "functional"].includes(suite)) {
    process.exitCode = await quality(plan, suite);
  } else {
    const selected = selectedPerformancePlan(plan, manifest, checkProjectRoot);
    const runs = selectPerformanceRuns(selected, suite);
    if (runs.some(({ testFiles }) => !testFiles.length)) {
      throw new Error("Unexpected empty performance selection.");
    }
    const violations = await runPerformanceRuns(runs);
    reportPerformanceViolations(violations);
    process.exitCode = violations.length ? 1 : 0;
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

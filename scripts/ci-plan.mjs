import { createExecutionSelection, selectionOutputs } from "./ci-execution-plan.mjs";

import { appendRunnerCommand } from "./ci-runner-output.mjs";
import { collectPerformanceTestPlan } from "./performance-test-runner.mjs";
import { fileURLToPath } from "node:url";
import { inspectChanges } from "./ci-selection.mjs";
import { validateDocumentation } from "./ci-documentation.mjs";

const checkProjectRoot = fileURLToPath(new URL("..", import.meta.url));

async function publishOutputs(outputs) {
  const output = Object.entries(outputs)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  await appendRunnerCommand("GITHUB_OUTPUT", output);
  process.stdout.write(output);
}

async function preflight(options) {
  let docs = false;
  if (!options.forceFull) {
    try {
      const { changes } = await inspectChanges(options);
      docs = changes.length > 0 && changes.every((file) => /^docs\/.*\.md$/.test(file));
    } catch {
      // The installed planner will record missing history and request the full gate.
    }
  }
  await publishOutputs({ docs: String(docs) });
}

try {
  const options = {
    root: checkProjectRoot,
    base: process.env["CI_BASE"],
    head: process.env["CI_HEAD"] || "HEAD",
    merge: process.env["CI_MERGE"],
    forceFull: process.env["CI_EVENT"] !== "pull_request",
  };
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--preflight") {
    await preflight(options);
  } else {
    if (args.length) {
      throw new Error("Unsupported CI planner arguments.");
    }
    const plan = await createExecutionSelection(options);
    if (plan.mode === "docs") {
      await validateDocumentation(checkProjectRoot);
    } else {
      await collectPerformanceTestPlan();
    }
    const outputs = selectionOutputs(plan);
    const selection = `${plan.reason}\n\n${plan.tests.length} selected test files.\n`;
    process.stdout.write(selection);
    await publishOutputs(outputs);
    await appendRunnerCommand("GITHUB_STEP_SUMMARY", `Selection: **${plan.mode}**. ${selection}`);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

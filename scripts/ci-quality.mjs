import { executeCommands, withCheckGuard } from "./check-execution.mjs";

function phase({ label }) {
  if (["docs:check", "dependencies:check", "audit"].includes(label)) {
    return "before";
  }
  if (["test", "test (affected)", "package:verify"].includes(label)) {
    return "after";
  }
  if (["format:check", "build", "typecheck:runtime", "typecheck:cache-lifecycle"].includes(label)) {
    return "second";
  }
  return "first";
}

async function runPair(first, second, cwd) {
  const results = await Promise.allSettled([
    executeCommands(first, cwd),
    executeCommands(second, cwd),
  ]);
  const statuses = results.map((result, index) => {
    const status = result.status === "fulfilled" ? result.value : 1;
    if (result.status === "rejected") {
      process.stderr.write(`Quality execution failed: ${result.reason}\n`);
    }
    if (status !== 0) {
      process.stderr.write(`Quality group ${index + 1} exited with status ${status}.\n`);
    }
    return status;
  });
  return statuses.find((status) => status !== 0) ?? 0;
}

export function runQualityChecks(commands, options) {
  const { before, first, second, after } = Object.groupBy(commands, phase);
  return withCheckGuard(async () => {
    const setup = await executeCommands(before ?? [], options.cwd);
    if (setup !== 0) {
      return setup;
    }
    const checks = await runPair(first ?? [], second ?? [], options.cwd);
    return checks || executeCommands(after ?? [], options.cwd);
  }, options);
}

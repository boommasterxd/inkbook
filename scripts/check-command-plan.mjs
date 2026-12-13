import { assertFullPerformanceEnvironment } from "./performance-test-runner.mjs";
import { fileURLToPath } from "node:url";

import { resolve } from "node:path";

export const checkProjectRoot = fileURLToPath(new URL("..", import.meta.url));

const nodeTask = (entry, ...args) => ({ entry, args });
const compiler = fileURLToPath(
  new URL("./bin/tsc", import.meta.resolve("typescript/package.json")),
);
const tasks = {
  architecture: nodeTask("scripts/verify-architecture.mjs"),
  audit: { npm: true, args: ["audit", "--omit=dev", "--audit-level=high"] },
  build: nodeTask("scripts/build.mjs"),
  "dead-code": nodeTask("scripts/run-dead-code-checks.mjs"),
  "dependencies:check": { npm: true, args: ["ls", "--all"] },
  "docs:check": nodeTask("scripts/ci-documentation.mjs"),
  duplication: nodeTask(fileURLToPath(import.meta.resolve("jscpd/run-jscpd.js"))),
  format: nodeTask(fileURLToPath(import.meta.resolve("prettier/bin/prettier.cjs")), "--write", "."),
  "format:check": nodeTask(
    fileURLToPath(import.meta.resolve("prettier/bin/prettier.cjs")),
    "--check",
    ".",
  ),
  lint: nodeTask(
    fileURLToPath(new URL("./bin/oxlint", import.meta.resolve("oxlint/package.json"))),
    ".",
    "--type-aware",
  ),
  "lint:layout": nodeTask("scripts/verify-source-layout.mjs"),
  "lint:styles": nodeTask("node_modules/stylelint/bin/stylelint.mjs", "src/**/*.css"),
  "package:verify": nodeTask("scripts/verify-package.mjs"),
  test: nodeTask(
    "scripts/run-validated-tests.mjs",
    "test/unit",
    "test/integration",
    "--",
    "run",
    "test/unit",
    "test/integration",
  ),
  "test:integration": nodeTask("node_modules/vitest/vitest.mjs", "run", "test/integration"),
  "test:performance": nodeTask("scripts/run-performance-tests.mjs"),
  "test:unit": nodeTask("node_modules/vitest/vitest.mjs", "run", "test/unit"),
  "typecheck:runtime": nodeTask(compiler, "--noEmit", "-p", "tsconfig.json"),
  "typecheck:test": nodeTask(compiler, "--noEmit", "-p", "test/tsconfig.json"),
  "typecheck:worker": nodeTask(compiler, "--noEmit", "-p", "tsconfig.worker.json"),
  "typecheck:cache-lifecycle": nodeTask(
    compiler,
    "--project",
    "scripts/cache-lifecycle/tsconfig.json",
  ),
};

const groups = {
  benchmark: ["test:performance"],
  ci: ["ci:quality", "benchmark"],
  "ci:quality": [
    "docs:check",
    "format:check",
    "dependencies:check",
    "lint",
    "lint:styles",
    "lint:layout",
    "architecture",
    "typecheck",
    "typecheck:worker",
    "test",
    "duplication",
    "dead-code",
    "audit",
    "build",
    "package:verify",
  ],
  typecheck: ["typecheck:runtime", "typecheck:test", "typecheck:cache-lifecycle"],
};

export function createCheckCommandPlan(
  name,
  extraArgs = [],
  npmEntry = process.env["npm_execpath"],
) {
  if (["ci", "benchmark", "test:performance"].includes(name)) {
    assertFullPerformanceEnvironment();
  }
  const group = Object.hasOwn(groups, name) ? groups[name] : undefined;
  if (group !== undefined) {
    if (extraArgs.length > 0 && group.length > 1) {
      throw new Error(`Check group ${name} does not accept additional arguments.`);
    }
    return group.flatMap((member) => createCheckCommandPlan(member, extraArgs, npmEntry));
  }
  const task = Object.hasOwn(tasks, name) ? tasks[name] : undefined;
  if (task === undefined) {
    throw new Error(`Unknown check: ${name}`);
  }
  if (task.npm && (npmEntry === undefined || npmEntry === null)) {
    throw new Error("Run npm checks through npm run.");
  }
  return [
    {
      label: name,
      command: process.execPath,
      args: [
        task.npm ? npmEntry : resolve(checkProjectRoot, task.entry),
        ...task.args,
        ...extraArgs,
      ],
    },
  ];
}

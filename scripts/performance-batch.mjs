import { clearTimeout as cancelTimer, setTimeout as scheduleTimer } from "node:timers";
import { forwardSignal, waitForShutdown } from "./check-execution.mjs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { compareStrings } from "./compare-strings.mjs";

import { spawn } from "node:child_process";

const OUTPUT_LIMIT = 32 * 1024 * 1024;
const DURATION_LIMIT = 20 * 60 * 1000;
const SHUTDOWN_LIMIT = 2_000;
const REFRESH_RATES = new Set([60, 90, 120, 144, 240]);

function normalizeFile(root, file) {
  if (typeof file !== "string" || file.length === 0) {
    throw new Error("Invalid test path.");
  }
  const normalized = relative(resolve(root), resolve(root, file));
  if (normalized === "" || normalized.startsWith("..") || isAbsolute(normalized)) {
    throw new Error("Test path escapes the workspace.");
  }
  return normalized.replaceAll("\\", "/");
}

function expectedFiles(root, testFiles) {
  if (!Array.isArray(testFiles) || testFiles.length === 0) {
    throw new Error("Empty test batch.");
  }
  const files = testFiles.map((file) => normalizeFile(root, file));
  if (new Set(files).size !== files.length) {
    throw new Error("Duplicate expected test file.");
  }
  return files.toSorted(compareStrings);
}

function consumeFile(root, path, remaining) {
  const file = normalizeFile(root, path);
  if (!remaining.delete(file)) {
    throw new Error(`Unexpected or duplicate test file: ${file}.`);
  }
  return file;
}

function assertComplete(remaining, kind) {
  if (remaining.size > 0) {
    throw new Error(`Missing ${kind}: ${[...remaining].join(", ")}.`);
  }
}

function parseTestResults(stdout, context) {
  const report = JSON.parse(stdout);
  if (!Array.isArray(report.testResults)) {
    throw new Error("Missing Vitest test results.");
  }
  const remaining = new Set(context.files);
  const violations = [];
  for (const result of report.testResults) {
    const file = consumeFile(context.root, result.name, remaining);
    if (!Array.isArray(result.assertionResults) || result.assertionResults.length === 0) {
      throw new Error(`No test assertions for ${file}.`);
    }
    for (const assertion of result.assertionResults) {
      if (assertion.status !== "passed") {
        violations.push({
          file,
          test: assertion.fullName ?? assertion.title ?? "Unknown test",
          message: assertion.failureMessages?.[0] ?? `Test status: ${assertion.status}`,
          refreshRate: context.refreshRate,
        });
      }
    }
    if (result.status !== "passed") {
      violations.push({
        file,
        test: "Test file",
        message: result.message || `File status: ${result.status}`,
        refreshRate: context.refreshRate,
      });
    }
  }
  assertComplete(remaining, "Vitest results");
  if (report.success !== true && violations.length === 0) {
    throw new Error("Vitest did not report a successful batch.");
  }
  return violations;
}

export function parseBatchReport({ root, testFiles, refreshRate, stdout }) {
  if (!REFRESH_RATES.has(refreshRate)) {
    throw new Error("Unsupported refresh rate.");
  }
  const files = expectedFiles(root, testFiles);
  const violations = parseTestResults(stdout, { root, files, refreshRate });
  return { files, violations };
}

function spawnBatch({ root, files, refreshRate }) {
  return spawn(
    process.execPath,
    [
      "--expose-gc",
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      ...files,
      "--fileParallelism=false",
      "--maxWorkers=1",
      "--isolate",
      "--reporter=json",
    ],
    {
      cwd: root,
      detached: process.platform !== "win32",
      env: { ...process.env, INKBOOK_PERFORMANCE_REFRESH_RATE: String(refreshRate) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

function captureBatch(child) {
  return new Promise((complete) => {
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let failure;
    let interruption;
    let shutdownDeadline;
    let shutdownTimer;
    let finishing = false;
    const interrupt = () => stop("Performance batch interrupted (SIGINT).", "SIGINT");
    const terminate = () => stop("Performance batch interrupted (SIGTERM).", "SIGTERM");
    const timeout = scheduleTimer(
      () => stop("Performance batch exceeded 20 minutes."),
      DURATION_LIMIT,
    );
    async function finish(code, signal) {
      if (finishing) {
        return;
      }
      finishing = true;
      cancelTimer(timeout);
      cancelTimer(shutdownTimer);
      let stopped = true;
      try {
        if (shutdownDeadline !== undefined) {
          stopped = await waitForShutdown(child, shutdownDeadline);
        }
      } catch {
        stopped = false;
      } finally {
        process.removeListener("SIGINT", interrupt);
        process.removeListener("SIGTERM", terminate);
      }
      if (!stopped) {
        failure = `${failure} Performance process group shutdown could not be verified.`;
      }
      complete({
        stdout,
        stderr,
        interruption,
        stopped,
        failure: failure ?? (code === 0 ? undefined : `Vitest exited with ${signal ?? code}.`),
      });
    }
    function stop(message, signal) {
      interruption ??= signal;
      if (shutdownDeadline !== undefined) {
        return;
      }
      failure ??= message;
      shutdownDeadline = performance.now() + SHUTDOWN_LIMIT;
      shutdownTimer = scheduleTimer(() => {
        failure += " Vitest did not close after process group termination.";
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        void finish(null, null);
      }, SHUTDOWN_LIMIT);
      try {
        forwardSignal(child, "SIGKILL");
      } catch {
        failure += " Performance process group could not be signaled.";
      }
    }
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    const append = (destination, chunk) => {
      if (failure !== undefined) {
        return;
      }
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > OUTPUT_LIMIT) {
        stop("Performance batch output exceeded 32 MiB.");
        return;
      }
      if (destination === "stdout") {
        stdout += chunk;
      } else {
        stderr += chunk;
      }
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => append("stdout", chunk));
    child.stderr.on("data", (chunk) => append("stderr", chunk));
    child.once("error", (error) => {
      failure ??= error.message;
    });
    child.once("close", (code, signal) => void finish(code, signal));
  });
}

export async function runPerformanceBatch({ root, testFiles, refreshRate }) {
  if (!REFRESH_RATES.has(refreshRate)) {
    throw new Error("Unsupported refresh rate.");
  }
  const files = expectedFiles(root, testFiles);
  const captured = await captureBatch(spawnBatch({ root, files, refreshRate }));
  if (captured.interruption !== undefined || !captured.stopped) {
    throw new Error(captured.failure);
  }
  let result = { files, violations: [] };
  try {
    result = parseBatchReport({ root, testFiles, refreshRate, ...captured });
  } catch (error) {
    result.violations.push({
      file: files.join(", "),
      test: "Batch report",
      message: error.message,
      refreshRate,
    });
  }
  if (captured.failure) {
    result.violations.push({
      file: files.join(", "),
      test: "Test process",
      message: captured.failure,
      refreshRate,
    });
  }
  return result;
}

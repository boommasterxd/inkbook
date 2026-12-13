import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { tmpdir } from "node:os";

const execute = promisify(execFile);
const directories = [];

export async function cleanupRepositories() {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
}

export async function git(root, ...args) {
  return (await execute("git", args, { cwd: root, encoding: "utf8" })).stdout.trim();
}

async function write(root, files) {
  await Promise.all(
    Object.entries(files).map(async ([filename, content]) => {
      const target = path.join(root, filename);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }),
  );
}

export async function commit(root, files = {}) {
  await write(root, files);
  await git(root, "add", "--all");
  await git(
    root,
    "-c",
    "user.name=CI Test",
    "-c",
    "user.email=ci@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "test: fixture",
  );
  return git(root, "rev-parse", "HEAD");
}

export async function createRepository(files) {
  const root = await mkdtemp(path.join(tmpdir(), "inkbook-ci-selection-"));
  directories.push(root);
  await git(root, "init", "--quiet", "--initial-branch=main");
  const base = await commit(root, files);
  return { root, base };
}

export async function mergeBranch(root, branch) {
  await git(
    root,
    "-c",
    "user.name=CI Test",
    "-c",
    "user.email=ci@example.invalid",
    "merge",
    "--quiet",
    "--no-ff",
    branch,
    "-m",
    "test: simulated merge",
  );
}

"use strict";

/** @typedef {{files: Record<string,string[]>, libraries:string[], exclude:string[], excludePrefixes?:string[], actions:string[], required:string[], skipTitle?:boolean, ci:string, repository:string}} Policy */
/** @typedef {{filename:string,status:string,patch?:string, additions?:number, deletions?:number}} File */

const excluded =
  /(?:^|[/:.-])(?:gradle|kotlin\w*|agp|flutter|jdk|node|nodejs|sdk|toolchain)(?:$|[/:.-])/i;
const version = /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)$/;

/** @param {string} block */
function dependency(block) {
  const values = new Map();
  for (const line of block.split("\n")) {
    const match = /^(?<key>[a-z-]+): (?<value>[^\r\n]+)$/.exec(line.trim())?.groups;
    if (!match || values.has(match.key)) {
      return null;
    }
    values.set(match.key, match.value.replace(/^"(?<name>[^"]+)"$/, "$1"));
  }
  const name = values.get("dependency-name");
  const next = values.get("dependency-version");
  const kind = values.get("update-type");
  if (!name || !next || !version.test(next)) {
    return null;
  }
  if (
    kind === "version-update:semver-patch" ||
    (kind === "version-update:semver-minor" && !next.startsWith("0."))
  ) {
    return { name, next };
  }
  return null;
}

/** @param {string} message */
function updates(message) {
  const parts = message.split("\n---\nupdated-dependencies:\n- ");
  if (parts.length !== 2) {
    return [];
  }
  const [body, trailer, extra] = parts[1].split("\n...\n");
  if (
    extra !== undefined ||
    !trailer ||
    !/^Signed-off-by: dependabot\[bot\] <support@github.com>$/.test(trailer.trim())
  ) {
    return [];
  }
  return body.split("\n- ").map(dependency);
}

/** @param {string} line */
function pin(line) {
  const match =
    /^[+-](?<indent>\s*(?:- )?uses: )(?<name>[\w.-]+\/[\w./-]+)@(?<sha>[a-f0-9]{40}) # v(?<tag>[\d.]+)$/.exec(
      line,
    )?.groups;
  return match && version.test(match.tag) ? match : null;
}

/** @param {string} removed @param {string} added @param {string[]} allowed */
function pinPair(removed, added, allowed) {
  const old = pin(removed);
  const next = pin(added);
  if (
    !old ||
    !next ||
    !removed.startsWith("-") ||
    !added.startsWith("+") ||
    old.indent !== next.indent ||
    old.name !== next.name ||
    !allowed.includes(old.name)
  ) {
    return null;
  }
  return { old, next };
}

/** @param {File} file @param {string[]} allowed */
function filePins(file, allowed) {
  if (!file.patch || !file.additions || file.additions !== file.deletions) {
    return null;
  }
  const pairs = [];
  const removed = [];
  let index = 0;
  for (const line of file.patch.split("\n")) {
    if (line.startsWith("-")) {
      removed.push(line);
    } else if (line.startsWith("+")) {
      if (index >= removed.length) {
        return null;
      }
      const pair = pinPair(removed[index++], line, allowed);
      if (!pair) {
        return null;
      }
      pairs.push(pair);
    } else {
      // A context line or hunk header ends the current change block.
      if (index !== removed.length) {
        return null;
      }
      removed.length = 0;
      index = 0;
    }
  }
  return index === removed.length && pairs.length === file.additions ? pairs : null;
}

/** @param {File[]} files @param {string[]} allowed @param {(repo:string,tag:string)=>string} resolve */
function actionGroup(files, allowed, resolve) {
  const pairs = new Map();
  for (const file of files) {
    const changes = filePins(file, allowed);
    if (!changes) {
      return false;
    }
    for (const { old, next } of changes) {
      const previous = pairs.get(old.name);
      if (
        previous &&
        (previous.old.sha !== old.sha ||
          previous.next.sha !== next.sha ||
          previous.old.tag !== old.tag ||
          previous.next.tag !== next.tag)
      ) {
        return false;
      }
      pairs.set(old.name, { old, next });
    }
  }
  return (
    pairs.size > 0 &&
    pairs.size <= 20 &&
    [...pairs.values()].every(({ old, next }) => actionAllowed(old, next, resolve))
  );
}

/** @param {Record<string,string>} old @param {Record<string,string>} next @param {(repo:string,tag:string)=>string} resolve */
function actionAllowed(old, next, resolve) {
  if (old.sha === next.sha) {
    return false;
  }
  const { name } = old;
  const [major, minor, patch] = old.tag.split(".").map(Number);
  const [a, b, c] = next.tag.split(".").map(Number);
  const repo = name.split("/").slice(0, 2).join("/");
  return (
    major === a &&
    ((a > 0 && b > minor) || (b === minor && c > patch)) &&
    resolve(repo, old.tag) === old.sha &&
    resolve(repo, next.tag) === next.sha
  );
}

/** @param {string} name @param {Policy} policy */
function needsReview(name, { exclude, excludePrefixes = [] }) {
  const normalized = name.toLowerCase();
  if (
    !Array.isArray(excludePrefixes) ||
    excludePrefixes.some(
      (prefix) =>
        typeof prefix !== "string" ||
        !prefix ||
        /\s/.test(prefix) ||
        normalized.startsWith(prefix.toLowerCase()),
    )
  ) {
    return true;
  }
  return exclude.some((entry) => {
    const rule = entry.toLowerCase();
    return rule.endsWith("/") ? normalized.startsWith(rule) : normalized === rule;
  });
}

/** @param {Policy} policy @param {string} branch @param {string} message @param {File[]} files @param {(repo:string,tag:string)=>string} resolve */
function eligible(policy, branch, message, files, resolve) {
  const [, ecosystem] = branch.split("/");
  const paths = policy.files[ecosystem];
  if (
    !branch.startsWith("dependabot/") ||
    !Array.isArray(paths) ||
    !files.length ||
    files.some((file) => file.status !== "modified" || !paths.includes(file.filename))
  ) {
    return false;
  }
  if (ecosystem === "github_actions") {
    return actionGroup(files, policy.actions, resolve);
  }
  if (ecosystem !== "npm_and_yarn") {
    return false;
  }
  const entries = updates(message);
  return (
    entries.length > 0 &&
    entries.every(
      (item) =>
        item &&
        policy.libraries.includes(item.name) &&
        (item.name === "@types/node" || !excluded.test(item.name)) &&
        !needsReview(item.name, policy),
    )
  );
}

module.exports = { eligible };

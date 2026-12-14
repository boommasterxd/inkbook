import { expect, it } from "vitest";
import { eligible } from "../../../.github/scripts/dependabot/policy.cjs";
import policy from "../../../.github/dependabot-policy.json" with { type: "json" };

function allows(names, overrides = {}) {
  const updates = names.map(
    (name) =>
      `- dependency-name: "${name}"\n  dependency-version: 1.2.3\n  update-type: version-update:semver-patch`,
  );
  const message = [
    "Update dependencies",
    "---",
    "updated-dependencies:",
    ...updates,
    "...",
    "Signed-off-by: dependabot[bot] <support@github.com>",
  ].join("\n");
  return eligible(
    { ...policy, libraries: names, ...overrides },
    "dependabot/npm_and_yarn/routine",
    message,
    [{ filename: "package-lock.json", status: "modified" }],
    () => {
      throw new Error("Unexpected Action lookup");
    },
  );
}

it("blocks the whole group for a literal prefix at the start of any member", () => {
  const rules = { excludePrefixes: ["other-", "ReAcT", "lib."] };
  expect(allows(["react"], rules)).toBe(false);
  expect(allows(["motion", "REACT-dom"], rules)).toBe(false);
  expect(allows(["lib.core"], rules)).toBe(false);
  expect(allows(["preact", "libxcore", "react"], { excludePrefixes: ["lib.", "react-"] })).toBe(
    true,
  );
  expect(allows(["preact", "libxcore"], rules)).toBe(true);
});

it("preserves exact and scoped exclusions independently of optional prefixes", () => {
  expect(allows(["react"])).toBe(true);
  expect(allows(["react"], { excludePrefixes: [] })).toBe(true);
  for (const name of ["OBSIDIAN", "Moment", "@CodeMirror/view"]) {
    expect(allows([name], { excludePrefixes: ["unrelated"] })).toBe(false);
  }
  expect(allows(["obsidian-tools", "moments", "@codemirrorx/view"])).toBe(true);
});

it("defers npm updates if the configured prefix list is malformed", () => {
  for (const excludePrefixes of [null, "other", [12], [""], [" react"]]) {
    expect(allows(["react"], { excludePrefixes })).toBe(false);
  }
});

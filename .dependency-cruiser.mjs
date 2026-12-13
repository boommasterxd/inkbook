import { dynamicEntries, embeddedEntries } from "./scripts/embedded-entries.mjs";
import { posix } from "node:path";

const source = "^src/";
const host = "^src/(?:obsidian/|main\\.ts$)";

function forbid(name, from, to) {
  return { name, severity: "error", from, to };
}

function layer(area, allowed) {
  return forbid(
    `${area}-dependencies`,
    { path: `^src/${area}/` },
    { path: source, pathNot: `^src/(?:${allowed})/` },
  );
}

// A compressed entry cannot import its own loader or source token. Only
// the outer plugin bundle can embed the four independent inner bundles.
function exact(file) {
  return `^${RegExp.escape(file)}$`;
}
const outer = "src/obsidian/plugin-runtime-source.ts";
const inputs = [...embeddedEntries.keys(), ...dynamicEntries.keys()];
const embeddedRules = [...embeddedEntries].map(([file, entry]) => {
  const target = posix.join(posix.dirname(file), entry + ".ts");
  const forbidden = file === outer ? [file, "src/obsidian/plugin-loader.ts"] : inputs;
  return forbid(
    `no-recursive-bundle-${posix.basename(entry)}`,
    { path: exact(target) },
    {
      path: forbidden.map(exact),
      reachable: true,
    },
  );
});

export default {
  forbidden: [
    ...embeddedRules,
    forbid("production-only", { path: source }, { pathNot: "^(?:src|node_modules)/" }),
    forbid("no-circular-dependencies", {}, { circular: true }),
    forbid("no-unresolved", { path: source }, { couldNotResolve: true }),
    forbid("no-node-builtins", { path: source }, { dependencyTypes: ["core"] }),
    forbid(
      "no-electron-or-moment",
      { path: source },
      {
        path: "(?:^|/)node_modules/(?:electron|moment)(?:/|$)",
      },
    ),
    forbid(
      "host-only-apis",
      { path: source, pathNot: host },
      {
        path: "(?:^|/)node_modules/(?:obsidian|@codemirror)(?:/|$)",
      },
    ),
    forbid(
      "react-only-in-host-and-ui",
      { path: source, pathNot: [host, "^src/rendering/ui/"] },
      {
        path: "(?:^|/)node_modules/react(?:-dom)?(?:/|$)",
      },
    ),
    forbid(
      "imperative-rendering",
      { path: "^src/rendering/(?:motion|scene)/" },
      {
        path: "^src/rendering/ui/",
      },
    ),
    forbid(
      "entry-only-loads-obsidian",
      { path: "^src/main\\.ts$" },
      {
        path: source,
        pathNot: "^src/obsidian/",
      },
    ),
    layer("domain", "domain"),
    layer("editor", "domain|editor"),
    layer("persistence", "domain|persistence"),
    layer("rendering", "domain|editor|rendering"),
    layer("obsidian", "domain|editor|persistence|rendering|obsidian"),
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs"],
      mainFields: ["types", "module", "main"],
      exportsFields: ["exports"],
      conditionNames: ["types", "import", "default"],
    },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};

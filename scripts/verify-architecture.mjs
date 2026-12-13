import { createGraph } from "./ci-selection-graph.mjs";
import { isBuiltin } from "node:module";
import { readHeadFiles } from "./ci-selection-git.mjs";

const allowed = new Map([
  ["main.ts", ["obsidian"]],
  ["domain", ["domain"]],
  ["editor", ["editor", "domain"]],
  ["persistence", ["persistence", "domain"]],
  ["rendering", ["rendering", "editor", "domain"]],
  ["obsidian", ["obsidian", "rendering", "persistence", "editor", "domain"]],
]);

function checkGraph(edges) {
  const active = new Set();
  const visited = new Set();
  function visit(file) {
    if (active.has(file)) {
      throw new Error(`Circular dependency through ${file}`);
    }
    if (visited.has(file)) {
      return;
    }
    active.add(file);
    const [, area] = file.split("/");
    for (const target of edges.get(file) ?? []) {
      const [, destination] = target.split("/");
      const crossesSceneBoundary =
        /^src\/rendering\/(?:scene|motion)\//u.test(file) && target.startsWith("src/rendering/ui/");
      if (crossesSceneBoundary || !allowed.get(area)?.includes(destination)) {
        throw new Error(`Invalid dependency: ${file} -> ${target}`);
      }
      visit(target);
    }
    active.delete(file);
    visited.add(file);
  }
  if (!edges.has("src/main.ts") || !edges.get("src/main.ts").size) {
    throw new Error("Missing source graph entry or dependencies.");
  }
  for (const file of edges.keys()) {
    visit(file);
  }
}

function checkImport(file, specifier) {
  if (isBuiltin(specifier) || /^(?:node:|(?:electron|moment)(?:\/|$))/u.test(specifier)) {
    throw new Error(`Host-incompatible import in ${file}: ${specifier}`);
  }
  if (file.startsWith("src/obsidian/") || file === "src/main.ts") {
    return;
  }
  if (
    /^(?:obsidian|@codemirror)(?:\/|$)/u.test(specifier) ||
    (!file.startsWith("src/rendering/ui/") && /^react(?:-dom)?(?:\/|$)/u.test(specifier))
  ) {
    throw new Error(`Host or UI dependency in ${file}: ${specifier}`);
  }
}

const root = process.cwd();
const files = await readHeadFiles(root);
const sources = new Map([...files].filter(([file]) => file.startsWith("src/")));
const { edges } = createGraph(root, sources, checkImport);
checkGraph(edges);
console.log(`Checked ${edges.size} source modules.`);

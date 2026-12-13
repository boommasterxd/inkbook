import { Visitor, parseSync } from "oxc-parser";
import { createRequire, isBuiltin } from "node:module";
import { ResolverFactory } from "oxc-resolver";
import { codeFile } from "./ci-selection-git.mjs";

import path from "node:path";

const embeddedEntries = new Map([
  ["src/persistence/worker/runtime/worker-source.ts", "./document-worker-entry"],
  ["src/rendering/ui/editor-chrome-source.ts", "./editor-chrome-entry"],
  ["src/obsidian/plugin-runtime-source.ts", "./plugin-runtime-entry"],
  ["src/obsidian/text/portable-math-source.ts", "./portable-math-entry"],
  ["src/obsidian/settings/import/import-example-source.ts", "./import-example-images"],
]);
const dynamicEntries = new Map([
  ["src/obsidian/plugin-loader.ts", "./plugin-runtime-entry"],
  ["src/obsidian/text/portable-math-loader.ts", "./portable-math-entry"],
  ["src/obsidian/settings/import/import-example-loader.ts", "./import-example-images"],
  [
    "src/obsidian/embeds/active-scene/editor-chrome-loader.ts",
    "../../../rendering/ui/editor-chrome-entry",
  ],
]);
const wasmModule = "brotli-dec-wasm/web/bg.wasm";

function named(node, name) {
  return node?.type === "Identifier" && node.name === name;
}

function moduleLiteral(node) {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral" && !node.expressions.length) {
    return node.quasis[0].value.cooked;
  }
  throw new Error("Nonliteral module dependency");
}

function callDependency({ callee, arguments: args }) {
  const [argument] = args;
  if (named(callee, "require")) {
    return moduleLiteral(argument);
  }
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    !["vi", "vitest"].some((name) => named(callee.object, name))
  ) {
    return null;
  }
  const method = callee.property.name;
  if (!["mock", "doMock", "importActual", "importMock"].includes(method)) {
    return null;
  }
  if (
    ["mock", "doMock"].includes(method) &&
    argument?.type === "ImportExpression" &&
    !argument.options
  ) {
    return moduleLiteral(argument.source);
  }
  return moduleLiteral(argument);
}

function dynamicDependency(filename, argument) {
  if (
    dynamicEntries.has(filename) &&
    argument.type === "CallExpression" &&
    named(argument.callee, "sanitizeOwnedModuleUrl") &&
    argument.arguments.length === 1 &&
    named(argument.arguments[0], "url")
  ) {
    return dynamicEntries.get(filename);
  }
  return moduleLiteral(argument);
}

function isImportMetaUrl(node) {
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    named(node.property, "url") &&
    node.object.type === "MetaProperty" &&
    named(node.object.meta, "import") &&
    named(node.object.property, "meta")
  );
}

function mappedFilesystemUrl(filename, node) {
  if (node?.type !== "TemplateLiteral") {
    return false;
  }
  const parts = node.quasis.map((part) => part.value.cooked);
  if (filename === "test/unit/persistence/serialization/text-roundtrip.test.ts") {
    return (
      parts.length === 4 &&
      parts[0] === "../../../../src/persistence/fonts/assets/" &&
      parts[1] === "-" &&
      parts[2] === "-" &&
      parts[3] === ".woff2" &&
      ["family", "weight", "style"].every((name, index) => named(node.expressions[index], name))
    );
  }
  return (
    filename === "test/unit/scripts/ci-plan-cli.test.mjs" &&
    parts.length === 2 &&
    parts[0] === "../../../" &&
    parts[1] === "" &&
    named(node.expressions[0], "file")
  );
}

function urlDependency(filename, node) {
  if (!named(node.callee, "URL") || !isImportMetaUrl(node.arguments[1])) {
    return null;
  }
  const [argument] = node.arguments;
  if (mappedFilesystemUrl(filename, argument)) {
    return null;
  }
  const specifier = moduleLiteral(argument);
  if (!codeFile.test(specifier)) {
    return null;
  }
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(filename), specifier));
  return target.startsWith("node_modules/") ? null : specifier;
}

function dependencies(filename, content) {
  const source = parseSync(filename, content);
  if (source.errors.length) {
    throw new Error(`Cannot parse ${filename}`);
  }
  const specifiers = new Set();
  const add = (specifier) => {
    if (specifier !== null) {
      specifiers.add(specifier);
    }
  };
  const addSource = (node) => {
    if (node.source) {
      add(moduleLiteral(node.source));
    }
  };
  try {
    new Visitor({
      ImportDeclaration: addSource,
      ExportNamedDeclaration: addSource,
      ExportAllDeclaration: addSource,
      TSExternalModuleReference: (node) => add(moduleLiteral(node.expression)),
      TSImportType: addSource,
      ImportExpression: (node) => add(dynamicDependency(filename, node.source)),
      CallExpression: (node) => add(callDependency(node)),
      NewExpression: (node) => add(urlDependency(filename, node)),
    }).visit(source.program);
  } catch (error) {
    throw new Error(`${error.message} (${filename})`, { cause: error });
  }
  const entry = embeddedEntries.get(filename);
  if (entry) {
    specifiers.add(entry);
  }
  return specifiers;
}

function localDependency(files, filename, specifier) {
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(filename), specifier));
  const stem = target.replace(/\.[cm]?jsx?$/, "");
  const candidates = [
    target,
    ...[".ts", ".tsx", ".mjs", ".js", ".mts", ".cts"].map((extension) => stem + extension),
    ...["ts", "tsx", "mjs", "js"].map((extension) => `${target}/index.${extension}`),
  ];
  const resolved = candidates.find((candidate) => files.has(candidate));
  if (!resolved) {
    throw new Error(`Unresolved dependency ${specifier} in ${filename}`);
  }
  return resolved;
}

function bundledFontAsset(filename, specifier) {
  if (filename !== "src/persistence/fonts/builtin-fonts.ts") {
    return null;
  }
  if (
    !/^\.\/assets\/(?:[a-zA-Z0-9-]+\.(?:woff2|ttf)\?inline|[a-zA-Z0-9-]+-OFL\.txt\?raw)$/.test(
      specifier,
    )
  ) {
    return null;
  }
  return path.posix.join(path.posix.dirname(filename), specifier.split("?")[0]);
}

function resolveDependency(resolver, root, files, filename, specifier) {
  const asset = bundledFontAsset(filename, specifier);
  if (asset) {
    if (files.has(asset)) {
      return asset;
    }
    throw new Error(`Unresolved dependency ${specifier} in ${filename}`);
  }
  if (specifier === `${wasmModule}?url&inline`) {
    try {
      createRequire(path.join(root, filename)).resolve(wasmModule);
    } catch {
      throw new Error(`Unresolved dependency ${specifier} in ${filename}`);
    }
    return null;
  }
  if (specifier.startsWith(".")) {
    return localDependency(files, filename, specifier);
  }
  if (isBuiltin(specifier)) {
    return null;
  }
  if (specifier === "obsidian" && files.has("test/adapters/obsidian/plugin.ts")) {
    return "test/adapters/obsidian/plugin.ts";
  }
  const file = path.join(root, filename);
  const external =
    resolver.resolveFileSync(file, specifier).path ?? resolver.resolveDtsSync(file, specifier).path;
  if (!external?.split(path.sep).includes("node_modules")) {
    throw new Error(`Unresolved dependency ${specifier} in ${filename}`);
  }
  return null;
}

export function createGraph(root, files, checkImport) {
  const resolver = new ResolverFactory({
    conditionNames: ["types", "import", "default"],
    mainFields: ["types", "module", "main"],
    extensions: [".ts", ".tsx", ".d.ts", ".js", ".mjs", ".cjs"],
  });
  const edges = new Map();
  for (const [filename, content] of files) {
    if (content === null) {
      continue;
    }
    const targets = new Set();
    for (const specifier of dependencies(filename, content)) {
      checkImport?.(filename, specifier);
      const target = resolveDependency(resolver, root, files, filename, specifier);
      if (target) {
        targets.add(target);
      }
    }
    edges.set(filename, targets);
  }
  return { edges };
}

export function reachable(edges, seeds) {
  const seen = new Set(seeds);
  for (const filename of seen) {
    for (const target of edges.get(filename) ?? []) {
      seen.add(target);
    }
  }
  return seen;
}

export function affectedFiles(graphs, changes) {
  const reverse = new Map();
  for (const { edges } of graphs) {
    for (const [filename, targets] of edges) {
      for (const target of targets) {
        if (!reverse.has(target)) {
          reverse.set(target, new Set());
        }
        reverse.get(target).add(filename);
      }
    }
  }
  return reachable(reverse, changes);
}

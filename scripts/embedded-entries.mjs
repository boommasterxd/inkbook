// The build replaces these source tokens with compressed JavaScript.
export const embeddedEntries = new Map([
  ["src/persistence/worker/runtime/worker-source.ts", "./document-worker-entry"],
  ["src/rendering/ui/editor-chrome-source.ts", "./editor-chrome-entry"],
  ["src/obsidian/plugin-runtime-source.ts", "./plugin-runtime-entry"],
  ["src/obsidian/text/portable-math-source.ts", "./portable-math-entry"],
  ["src/obsidian/settings/import/import-example-source.ts", "./import-example-images"],
]);
export const dynamicEntries = new Map([
  ["src/obsidian/plugin-loader.ts", "./plugin-runtime-entry"],
  ["src/obsidian/text/portable-math-loader.ts", "./portable-math-entry"],
  ["src/obsidian/settings/import/import-example-loader.ts", "./import-example-images"],
  [
    "src/obsidian/embeds/active-scene/editor-chrome-loader.ts",
    "../../../rendering/ui/editor-chrome-entry",
  ],
]);

export function named(node, name) {
  return node?.type === "Identifier" && node.name === name;
}

export function moduleLiteral(node) {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral" && !node.expressions.length) {
    return node.quasis[0].value.cooked;
  }
  throw new Error("Nonliteral module dependency");
}

export function dynamicDependency(filename, argument) {
  if (
    dynamicEntries.has(filename) &&
    argument.type === "CallExpression" &&
    named(argument.callee, "sanitizeOwnedModuleUrl") &&
    argument.arguments.length === 1 &&
    named(argument.arguments[0], "url")
  ) {
    return dynamicEntries.get(filename);
  }
  try {
    return moduleLiteral(argument);
  } catch (error) {
    throw new Error(`Unrecognized dynamic import in ${filename}`, { cause: error });
  }
}

import { fileURLToPath } from "node:url";
import { globSync } from "node:fs";
import { registerHooks } from "node:module";
import rules from "../.dependency-cruiser.mjs";

// TypeScript 7.0 lacks the compiler API dependency-cruiser needs. Scope the
// compatible parser to its own imports in this process only.
const parser = new Map([
  ["typescript", import.meta.resolve("typescript-architecture")],
  ["typescript/package.json", import.meta.resolve("typescript-architecture/package.json")],
]);
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = parser.get(specifier);
    if (url && context.parentURL?.includes("/node_modules/dependency-cruiser/")) {
      return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

try {
  const { cruise, format } = await import("dependency-cruiser");
  const { options, ...ruleSet } = rules;
  // Resolve the package export before esbuild adds its inline asset query.
  const wasm = fileURLToPath(import.meta.resolve("brotli-dec-wasm/web/bg.wasm"));
  const { output } = await cruise(
    ["src"],
    { ...options, ruleSet, validate: true },
    {
      alias: { "brotli-dec-wasm/web/bg.wasm$": wasm },
    },
  );
  const modules = new Map(output.modules.map((item) => [item.source, item]));
  const sources = globSync("src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
  const missing = sources.find((file) => !modules.has(file.replaceAll("\\", "/")));
  const entry = modules.get("src/main.ts");
  if (missing || !entry?.dependencies.some(({ resolved }) => resolved.startsWith("src/"))) {
    throw new Error(`Incomplete architecture scan: ${missing ?? "missing entry dependencies"}`);
  }
  const result = await format(output, { outputType: "err" });
  process.stdout.write(result.output);
  if (result.exitCode !== 0 || output.summary.error !== 0) {
    process.exitCode = 1;
  }
} finally {
  hook.deregister();
}

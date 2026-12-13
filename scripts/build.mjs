import { build, context } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { gzipSync } from "node:zlib";
import { minify } from "terser";
import { wrapPluginRuntime } from "./embedded-runtime-module.mjs";

const production = !process.argv.includes("--watch");
const [license, thirdPartyNotices] = await Promise.all([
  readFile("LICENSE", "utf8"),
  readFile("THIRD-PARTY-NOTICES.txt", "utf8"),
]);
const licenseBanner = `/*!\n${license.trim()}\n\n${thirdPartyNotices.trim()}\n*/`;
const workerEntry = resolve("src/persistence/worker/runtime/document-worker-entry.ts");
const workerSourceModule = resolve("src/persistence/worker/runtime/worker-source.ts");
const editorChromeEntry = resolve("src/rendering/ui/editor-chrome-entry.ts");
const editorChromeSourceModule = resolve("src/rendering/ui/editor-chrome-source.ts");
const portableMathEntry = resolve("src/obsidian/text/portable-math-entry.ts");
const portableMathSourceModule = resolve("src/obsidian/text/portable-math-source.ts");
const importExampleEntry = resolve("src/obsidian/settings/import/import-example-images.ts");
const importExampleSourceModule = resolve("src/obsidian/settings/import/import-example-source.ts");
const pluginRuntimeEntry = resolve("src/obsidian/plugin-runtime-entry.ts");
const pluginRuntimeSourceModule = resolve("src/obsidian/plugin-runtime-source.ts");
const builtinFontDirectory = resolve("src/persistence/fonts/assets");
const brotliWasmAsset = fileURLToPath(import.meta.resolve("brotli-dec-wasm/web/bg.wasm"));
const base91Alphabet =
  "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}~";
const terserOptions = {
  compress: { passes: 3, toplevel: true, unsafe_arrows: true },
  ecma: 2022,
  format: { comments: false },
  mangle: { toplevel: true },
};

async function optimizeJavaScript(source, module = false) {
  const optimized = await minify(source, { ...terserOptions, module });
  if (optimized.code === undefined) {
    throw new Error("Production minification produced no output.");
  }
  return optimized.code;
}

function encodeBase91(bytes) {
  let encoded = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer |= byte << bits;
    bits += 8;
    if (bits <= 13) {
      continue;
    }
    let value = buffer & 8191;
    const consumed = value > 88 ? 13 : 14;
    if (consumed === 14) {
      value = buffer & 16383;
    }
    buffer >>>= consumed;
    bits -= consumed;
    encoded += base91Alphabet[value % 91] + base91Alphabet[Math.floor(value / 91)];
  }
  if (bits > 0) {
    encoded += base91Alphabet[buffer % 91];
    if (bits > 7 || buffer > 90) {
      encoded += base91Alphabet[Math.floor(buffer / 91)];
    }
  }
  return encoded;
}

function embeddedJavaScript({
  entry,
  external = [],
  forbiddenInputs,
  filter,
  format,
  marker,
  name,
  plugins = [],
  sourceModule,
  token,
  watchFiles = [],
  wrap = (source) => source,
}) {
  // Compression keeps distribution compact; the complete executable entries remain public source.
  return {
    name,
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter }, async ({ path }) => {
        if (resolve(path) !== sourceModule) {
          return undefined;
        }
        const embeddedBuild = await build({
          bundle: true,
          charset: "utf8",
          entryPoints: [entry],
          external,
          format,
          logLevel: "silent",
          loader: { ".woff2": "base64", ".ttf": "base64", ".wasm": "base64", ".txt": "text" },
          metafile: true,
          minify: production,
          platform: "browser",
          plugins,
          sourcemap: false,
          target: "es2022",
          write: false,
        });
        if (
          forbiddenInputs &&
          Object.keys(embeddedBuild.metafile.inputs).some((input) => forbiddenInputs.test(input))
        ) {
          throw new Error(`${name} eagerly includes optional embedded modules or assets.`);
        }
        const [output] = embeddedBuild.outputFiles;
        if (output === undefined) {
          throw new Error(`${name} build produced no JavaScript.`);
        }
        const bundledSource = production
          ? await optimizeJavaScript(output.text, format === "esm")
          : output.text;
        const embeddedSource = wrap(bundledSource);
        if (!embeddedSource.includes(marker)) {
          throw new Error(`${name} build is missing its runtime marker.`);
        }
        const source = await readFile(sourceModule, "utf8");
        const compressedSource = encodeBase91(gzipSync(embeddedSource, { level: 9, memLevel: 9 }));
        return {
          contents: source.replace(token, () => compressedSource),
          loader: "ts",
          watchFiles: [
            ...watchFiles,
            ...Object.keys(embeddedBuild.metafile.inputs).map((input) =>
              resolve(input.replace(/\?(?:raw|url&inline|inline)$/, "")),
            ),
          ],
        };
      });
    },
  };
}

const embeddedFontBinaries = {
  name: "embedded-font-binaries",
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /\.(?:woff2|ttf|wasm)$/ }, async ({ path, suffix }) => {
      const builtin = suffix === "?inline" && dirname(path) === builtinFontDirectory;
      const brotli = suffix === "?url&inline" && path === brotliWasmAsset;
      if (!builtin && !brotli) {
        return undefined;
      }
      const bytes = await readFile(path);
      const compressed = gzipSync(bytes, { level: 9, memLevel: 9 }).toString("base64");
      const payload = `data:application/gzip;length=${bytes.length};base64,${compressed}`;
      return { contents: `export default ${JSON.stringify(payload)};`, loader: "js" };
    });
  },
};

const embeddedDocumentWorker = embeddedJavaScript({
  entry: workerEntry,
  filter: /worker-source\.ts$/,
  format: "iife",
  marker: "inkbook-worker-bootstrap",
  name: "embedded-document-worker",
  plugins: [embeddedFontBinaries],
  sourceModule: workerSourceModule,
  token: "__INKBOOK_DOCUMENT_WORKER_SOURCE__",
});

const embeddedEditorChrome = embeddedJavaScript({
  entry: editorChromeEntry,
  filter: /editor-chrome-source\.ts$/,
  format: "esm",
  marker: "mountEditorChrome",
  name: "embedded-editor-chrome",
  sourceModule: editorChromeSourceModule,
  token: "__INKBOOK_EDITOR_CHROME_SOURCE__",
});

const embeddedPortableMath = embeddedJavaScript({
  entry: portableMathEntry,
  filter: /portable-math-source\.ts$/,
  format: "esm",
  marker: "createPortableMathRenderer",
  name: "embedded-portable-math",
  sourceModule: portableMathSourceModule,
  token: "__INKBOOK_PORTABLE_MATH_SOURCE__",
});

const embeddedImportExamples = embeddedJavaScript({
  entry: importExampleEntry,
  filter: /import-example-source\.ts$/,
  format: "esm",
  marker: "IMPORT_EXAMPLE_IMAGES",
  name: "embedded-import-examples",
  sourceModule: importExampleSourceModule,
  token: "__INKBOOK_IMPORT_EXAMPLES_SOURCE__",
});

const embeddedPluginRuntime = embeddedJavaScript({
  entry: pluginRuntimeEntry,
  external: ["obsidian", "@codemirror/*", "@lezer/*"],
  forbiddenInputs:
    /(?:node_modules\/@mathjax\/|obsidian\/text\/(?:portable-math-renderer|math-font-data)\.ts$|obsidian\/settings\/import\/import-example-images\.ts$)/,
  filter: /plugin-runtime-source\.ts$/,
  format: "cjs",
  marker: "inkbook-plugin-bootstrap",
  name: "embedded-plugin-runtime",
  plugins: [
    embeddedDocumentWorker,
    embeddedEditorChrome,
    embeddedPortableMath,
    embeddedImportExamples,
    embeddedFontBinaries,
  ],
  sourceModule: pluginRuntimeSourceModule,
  token: "__INKBOOK_PLUGIN_RUNTIME_SOURCE__",
  watchFiles: [importExampleEntry],
  wrap: wrapPluginRuntime,
});

const buildOptions = {
  banner: { js: licenseBanner },
  bundle: true,
  charset: "utf8",
  entryNames: "[name]",
  entryPoints: {
    main: "src/main.ts",
    styles: "src/obsidian/styles/inkbook.css",
  },
  external: ["obsidian", "@codemirror/*", "@lezer/*"],
  format: "cjs",
  logLevel: "info",
  loader: { ".woff2": "base64", ".ttf": "base64", ".wasm": "base64", ".txt": "text" },
  minify: production,
  outdir: "dist",
  platform: "browser",
  plugins: [embeddedPluginRuntime],
  sourcemap: production ? false : "inline",
  target: "es2022",
};

async function copyManifest() {
  await mkdir("dist", { recursive: true });
  await copyFile("manifest.json", "dist/manifest.json");
}

async function optimizeMainBundle() {
  const outputPath = resolve("dist/main.js");
  const source = await readFile(outputPath, "utf8");
  await writeFile(outputPath, `${licenseBanner}\n${await optimizeJavaScript(source)}`, "utf8");
}

await rm("dist", { force: true, recursive: true });

if (production) {
  await build(buildOptions);
  await optimizeMainBundle();
  await copyManifest();
} else {
  const buildContext = await context({
    ...buildOptions,
    plugins: [
      embeddedPluginRuntime,
      {
        name: "copy-manifest",
        setup(pluginBuild) {
          pluginBuild.onEnd(copyManifest);
        },
      },
    ],
  });
  await buildContext.watch();
  process.once("SIGINT", () => {
    void buildContext.dispose().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  });
}

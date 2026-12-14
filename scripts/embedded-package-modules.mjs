import { readFile, readdir } from "node:fs/promises";
import { IMPORT_EXAMPLE_IMAGES } from "../src/obsidian/settings/import/import-example-images.ts";
import { Visitor } from "oxc-parser";
import { compareStrings } from "./compare-strings.mjs";
import { createHash } from "node:crypto";
import { decodeEmbeddedSource } from "../src/persistence/worker/runtime/embedded-source.ts";
import { gunzipSync } from "node:zlib";
import { parseSource } from "./parse-source.mjs";

function parseModule(source) {
  const { program, errors } = parseSource("embedded.js", source);
  if (errors.length > 0) {
    throw new Error("Embedded package JavaScript is malformed.");
  }
  return program;
}

/** Reads actual encoded payloads without executing them or maintaining a second decoder. */
export async function readEmbeddedModules(source) {
  return readEmbeddedModulesIn(parseModule(source));
}

async function readEmbeddedModulesIn(ast) {
  // This prefix encodes the fixed gzip header used by the native build.
  const encoded = matchingStrings(ast, (value) => value.startsWith("<Ah!!!!!"));
  const modules = await Promise.all(
    encoded.map((value) => decodeEmbeddedSource(value, globalThis)),
  );
  return modules.map((source) => ({ source, ast: parseModule(source) }));
}

function hasExport(ast, name) {
  return ast.body.some((statement) => {
    if (statement.type === "ExportNamedDeclaration") {
      if (
        statement.specifiers.some(({ exported }) =>
          exported.type === "Identifier" ? exported.name === name : exported.value === name,
        )
      ) {
        return true;
      }
    } else if (statement.type !== "ExportDefaultDeclaration") {
      return false;
    }
    const { declaration } = statement;
    return (
      (declaration?.type === "ClassDeclaration" || declaration?.type === "FunctionDeclaration") &&
      declaration.id?.name === name
    );
  });
}

function standaloneModule(modules, exportName) {
  const [embedded, ...duplicates] = modules.filter(({ ast }) => hasExport(ast, exportName));
  if (embedded === undefined || duplicates.length > 0) {
    throw new Error(`Package must contain exactly one embedded module exporting ${exportName}.`);
  }
  if (
    embedded.ast.body.some(
      (statement) =>
        statement.type === "ImportDeclaration" ||
        statement.type === "ExportAllDeclaration" ||
        (statement.type === "ExportNamedDeclaration" && statement.source !== null),
    )
  ) {
    throw new Error(
      `The embedded module exporting ${exportName} must bundle its offline dependencies.`,
    );
  }
  return embedded;
}

function matchingStrings(ast, matches) {
  const strings = [];
  new Visitor({
    Literal({ value }) {
      if (typeof value === "string" && matches(value)) {
        strings.push(value);
      }
    },
  }).visit(ast);
  return strings;
}

function pngUrls(ast) {
  return matchingStrings(ast, (value) => value.startsWith("data:image/png;base64,")).toSorted(
    compareStrings,
  );
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyPackagedFontBinaries(ast) {
  const directory = "src/persistence/fonts/assets";
  const files = (await readdir(directory)).filter((name) => /\.(?:woff2|ttf)$/.test(name));
  const sources = await Promise.all([
    ...files.map((name) => readFile(`${directory}/${name}`)),
    readFile(new URL(import.meta.resolve("brotli-dec-wasm/web/bg.wasm"))),
  ]);
  const raw = new Set(sources.map((bytes) => bytes.toString("base64")));
  const expected = new Set(sources.map(sha256));
  const maximumBytes = Math.max(...sources.map((bytes) => bytes.length));
  const payloads = matchingStrings(ast, (value) => {
    if (
      raw.has(value) ||
      (value.startsWith("data:") && raw.has(value.slice(value.indexOf(",") + 1)))
    ) {
      throw new Error("The plugin runtime must defer raw font and Brotli WASM data.");
    }
    return value.startsWith("data:application/gzip;length=");
  });
  for (const payload of payloads) {
    const parsed = /^data:application\/gzip;length=(?<length>[1-9]\d*);base64,(?<payload>.*)$/.exec(
      payload,
    );
    if (parsed === null) {
      throw new Error("The packaged font binary has an invalid header.");
    }
    const { length, payload: base64 } = parsed.groups;
    const bytes = gunzipSync(Buffer.from(base64, "base64"), { maxOutputLength: maximumBytes });
    if (bytes.length !== Number(length) || !expected.delete(sha256(bytes))) {
      throw new Error("The packaged font binaries must preserve exact source bytes once each.");
    }
  }
  if (expected.size !== 0) {
    throw new Error("The package is missing a compressed font or Brotli WASM binary.");
  }
}

export async function verifyEmbeddedPackageModules(outputMain) {
  const runtimes = (await readEmbeddedModules(outputMain)).filter((module) =>
    hasExport(module.ast, "activateInkbookPlugin"),
  );
  if (runtimes.length !== 1) {
    throw new Error("Package must contain exactly one embedded plugin runtime.");
  }
  const [runtime] = runtimes;
  const modules = await readEmbeddedModulesIn(runtime.ast);
  standaloneModule(modules, "mountEditorChrome");
  standaloneModule(modules, "createPortableMathRenderer");
  const examples = standaloneModule(modules, "IMPORT_EXAMPLE_IMAGES");
  const expectedUrls = IMPORT_EXAMPLE_IMAGES.flatMap(({ before, after }) => [
    before.src,
    after.src,
  ]).toSorted(compareStrings);
  const actualUrls = pngUrls(examples.ast);
  if (
    actualUrls.length !== expectedUrls.length ||
    actualUrls.some((url, index) => url !== expectedUrls[index])
  ) {
    throw new Error("The embedded import examples must preserve all source PNG bytes.");
  }
  const eagerUrls = new Set(pngUrls(runtime.ast));
  if (expectedUrls.some((url) => eagerUrls.has(url))) {
    throw new Error("The plugin runtime must defer the import example PNG data.");
  }
  await verifyPackagedFontBinaries(runtime.ast);
}

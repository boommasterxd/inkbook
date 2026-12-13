import { EmbeddedModuleLoader, sanitizeOwnedModuleUrl } from "../../runtime/embedded-module-loader";
import type { ExampleImage, IMPORT_EXAMPLE_IMAGES } from "./import-example-images";
import { IMPORT_EXAMPLES_GZIP } from "./import-example-source";
import { isRecord } from "../../../domain/settings/validation";

interface ImportExampleModule {
  readonly IMPORT_EXAMPLE_IMAGES: typeof IMPORT_EXAMPLE_IMAGES;
}

type Capture = ImportExampleModule["IMPORT_EXAMPLE_IMAGES"][number];

const loader = new EmbeddedModuleLoader(
  { source: IMPORT_EXAMPLES_GZIP, label: "import examples", validate: requireImportExampleModule },
  async (url) => import(sanitizeOwnedModuleUrl(url)),
);

export function acquireImportExamples(owningWindow: unknown) {
  return loader.acquire(owningWindow);
}

function requireImportExampleModule(value: unknown): ImportExampleModule {
  if (
    !isRecord(value) ||
    !Array.isArray(value.IMPORT_EXAMPLE_IMAGES) ||
    !value.IMPORT_EXAMPLE_IMAGES.every(isCapture)
  ) {
    throw new Error("The embedded import examples module is invalid.");
  }
  return { IMPORT_EXAMPLE_IMAGES: value.IMPORT_EXAMPLE_IMAGES };
}

function isCapture(value: unknown): value is Capture {
  if (!isRecord(value)) {
    return false;
  }
  const { id } = value;
  return (
    (id === "diagram" || id === "print" || id === "cursive") &&
    isCaptureImage(value.before, `import.example.${id}.before`) &&
    isCaptureImage(value.after, `import.example.${id}.after`)
  );
}

function isCaptureImage(value: unknown, alt: ExampleImage["alt"]): value is ExampleImage {
  return (
    isRecord(value) &&
    typeof value.src === "string" &&
    value.src.startsWith("data:image/png;base64,") &&
    Number.isSafeInteger(value.width) &&
    Number.isSafeInteger(value.height) &&
    value.alt === alt &&
    value.altParameters === undefined
  );
}

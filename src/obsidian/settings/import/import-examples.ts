import type { ExampleImage, ImportExampleId } from "./import-example-images";
import { type ImagePair, createImportExampleComparison } from "./import-example-comparison";
import type { ImportViewContext } from "./import-findings";
import type { Localization } from "../../../domain/localization";
import { SettingsPanelMotion } from "../settings-panel-motion";
import { acquireImportExamples } from "./import-example-loader";
import { canonicalizeGeometryNumber } from "../../../domain/schema/canonical";
import { setIcon } from "obsidian";

const EXAMPLES: readonly ImportExampleId[] = [
  "diagram",
  "print",
  "cursive",
  "corners",
  "precision",
];
type Captures = typeof import("./import-example-images").IMPORT_EXAMPLE_IMAGES;

/** Each expanded finding keeps its own position and reuses a single image pair. */
export function renderImportExamples(
  container: HTMLElement,
  context: ImportViewContext,
  initial: ImportExampleId,
): void {
  const { localization, state } = context;
  const key = context.path ?? "examples";
  let selected = state?.examples?.get(key) ?? initial;
  const { title, comparison, note, hint, motion } = createGallery(container, context, navigate);
  function navigate(step: number): void {
    const index = (EXAMPLES.indexOf(selected) + step + EXAMPLES.length) % EXAMPLES.length;
    selected = EXAMPLES[index]!;
    if (state) {
      state.examples ??= new Map();
      state.examples.set(key, selected);
    }
    motion.updateContent(() => publish(selected));
  }
  let published: ImportExampleId | undefined;
  let captures: Captures | undefined;
  let pending: ReturnType<typeof acquireImportExamples> | undefined;
  let disposed = false;
  context.own(() => {
    disposed = true;
    pending?.release();
  });

  publish(selected);

  function publish(example: ImportExampleId): void {
    title.textContent = localization.t(`import.example.${example}.title`);
    hint.hidden = !isCapture(example);
    const assets = examplePair(example, localization, captures);
    if (assets === undefined) {
      if (published !== undefined) {
        comparison.publish(undefined);
      }
      published = undefined;
      note.textContent = localization.t("import.examplesLoading");
      prepare(example);
      return;
    }
    const animate = example !== initial || published !== undefined;
    published = example;
    comparison.publish(assets);
    note.textContent = localization.t(`import.example.${example}.note`);
    if (animate) {
      comparison.animate();
    }
  }

  function prepare(example: ImportExampleId): void {
    if (!isCapture(example) || captures !== undefined || pending !== undefined || disposed) {
      return;
    }
    const { lease, finish } = loadExamples(container, () => {
      pending = undefined;
    });
    pending = lease;
    void lease.module.then(
      ({ IMPORT_EXAMPLE_IMAGES: images }) => {
        finish();
        if (disposed) {
          return;
        }
        captures = images;
        if (isCapture(selected)) {
          motion.updateContent(() => publish(selected));
        }
      },
      () => {
        finish();
        if (!disposed && isCapture(selected)) {
          motion.updateContent(() => {
            note.textContent = localization.t("import.examplesUnavailable");
          });
        }
      },
    );
  }
}

function createGallery(
  container: HTMLElement,
  context: ImportViewContext,
  navigate: (step: number) => void,
) {
  const { localization } = context;
  const section = container.createEl("section", { cls: "inkbook-import-examples" });
  section.setAttribute("aria-label", localization.t("import.examples"));
  const header = section.createDiv({ cls: "inkbook-import-example-header" });
  const title = header.createSpan({ attr: { "aria-live": "polite" } });
  const comparison = createImportExampleComparison(section, context);
  const caption = section.createDiv();
  const note = caption.createEl("p", {
    cls: "inkbook-import-examples-note",
    attr: { role: "status", "aria-atomic": "true" },
  });
  const hint = caption.createEl("p", {
    cls: "inkbook-import-examples-intro",
    text: localization.t("import.examplesIntro"),
  });
  const motion = new SettingsPanelMotion(caption, context.readMotion, context.observeMotion);
  context.own(() => motion.dispose());
  for (const step of [-1, 1]) {
    const label = localization.t(step < 0 ? "import.previousExample" : "import.nextExample");
    const button = header.createEl("button", {
      cls: "clickable-icon",
      type: "button",
      attr: { "aria-label": label, title: label },
    });
    setIcon(button, step < 0 ? "chevron-left" : "chevron-right");
    if (step < 0) {
      header.prepend(button);
    }
    const activate = () => navigate(step);
    button.addEventListener("click", activate);
    context.own(() => button.removeEventListener("click", activate));
  }
  return { title, comparison, note, hint, motion };
}

function isCapture(example: ImportExampleId): boolean {
  return example !== "corners" && example !== "precision";
}

function examplePair(
  example: ImportExampleId,
  localization: Localization,
  captures?: Captures,
): ImagePair | undefined {
  if (example === "precision") {
    return coordinateExample(localization);
  }
  if (example === "corners") {
    return {
      before: roundedRectangle(18, "import.example.corners.before"),
      after: roundedRectangle(0, "import.example.corners.after"),
    };
  }
  return captures?.find(({ id }) => id === example);
}

function roundedRectangle(radius: number, alt: ExampleImage["alt"]): ExampleImage {
  // Match the source and native rectangle extents, isolating the discarded corner radius.
  return exampleSvg(
    `<rect x="82" y="30" width="116" height="70" rx="${radius}" fill="none" stroke="#212121" stroke-width="3"/>`,
    alt,
  );
}

function coordinateExample(localization: Localization): ImagePair {
  const original = 12.3456;
  return {
    before: coordinateDiagram(original, "import.example.precision.before", localization),
    after: coordinateDiagram(
      canonicalizeGeometryNumber(original),
      "import.example.precision.after",
      localization,
    ),
  };
}

function coordinateDiagram(
  coordinate: number,
  alt: ExampleImage["alt"],
  localization: Localization,
): ExampleImage {
  // The magnified axis runs from 12.345 to 12.347 in both panels.
  const x = 48 + Math.round((coordinate - 12.345) * 92_000);
  const value = localization.number(coordinate, { maximumFractionDigits: 4 });
  const diagram = `<text x="140" y="55" text-anchor="middle" font-family="sans-serif" font-size="29" fill="#212121">x = ${value}</text><path d="M48 93H232M48 86V100M140 86V100M232 86V100" fill="none" stroke="#595959" stroke-width="2"/><circle cx="${x}" cy="93" r="6" fill="#1356A1"/>`;
  return { ...exampleSvg(diagram, alt), altParameters: { value } };
}

function exampleSvg(content: string, alt: ExampleImage["alt"]): ExampleImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 130"><rect width="280" height="130" fill="#F5F5F5"/>${content}</svg>`;
  return { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: 280, height: 130, alt };
}

function loadExamples(container: HTMLElement, clear: () => void) {
  const lease = acquireImportExamples(container.ownerDocument.defaultView);
  return {
    lease,
    finish: () => {
      lease.release();
      clear();
    },
  };
}

import type { ImportViewContext } from "./import-findings";
import { animateOwnedElement } from "../../runtime/element-motion";
import { createImportPaper } from "./import-illustration";
import { observeEffectiveMotion } from "../../runtime/effective-motion";

export type PendingImportOperation = "scan" | "import" | "undo" | "cleanup";

/** A decorative, operation-owned scan illustration; it never represents measured progress. */
export function renderImportStatus(
  container: HTMLElement,
  title: string,
  operation: PendingImportOperation,
  context: ImportViewContext,
): { stop: () => void } {
  const root = container.createDiv({ cls: "inkbook-import-progress" });
  const graphic = scanIllustration(root);
  const heading = root.createEl("h3", { text: title });
  root.createEl("p", {
    cls: "inkbook-import-progress-description",
    text: context.localization.t(descriptions[operation]),
  });
  const safety = root.createEl("p", {
    cls: "inkbook-import-progress-safety",
    text:
      operation === "scan"
        ? context.localization.t("import.scanSafety")
        : context.localization.t("import.operationSafety"),
  });
  const { ownerDocument } = root;
  let reduced = false;
  let stopped = false;
  let disposed = false;
  let animations: ReturnType<typeof animateOwnedElement>[] = [];
  const finish = (): void => {
    for (const animation of animations) {
      animation.cancel();
    }
    animations = [];
    for (const line of graphic.lines) {
      line.style.removeProperty("stroke-dashoffset");
    }
    graphic.beam.style.removeProperty("transform");
  };
  const update = (): void => {
    finish();
    if (disposed || stopped || reduced || ownerDocument.hidden) {
      return;
    }
    animations = graphic.lines.map((line, index) =>
      animateOwnedElement(
        line,
        { strokeDashoffset: [1, 0, 0, 1] },
        { duration: 2.4, delay: index * 0.16, repeat: Infinity, ease: "easeInOut" },
      ),
    );
    animations.push(
      animateOwnedElement(
        graphic.beam,
        { transform: ["translateY(0px)", "translateY(30px)"] },
        { duration: 1.2, repeat: Infinity, repeatType: "reverse", ease: "easeInOut" },
      ),
    );
  };
  const releasePreference = observeEffectiveMotion(
    root,
    context.readMotion,
    (nextReduced) => {
      reduced = nextReduced;
      update();
    },
    context.observeMotion,
  );
  ownerDocument.addEventListener("visibilitychange", update);
  context.own(() => {
    disposed = true;
    releasePreference();
    ownerDocument.removeEventListener("visibilitychange", update);
    finish();
  });
  return {
    stop: () => {
      stopped = true;
      finish();
      heading.textContent = context.localization.t("import.stopping");
      safety.textContent =
        operation === "scan"
          ? context.localization.t("import.scanStopping")
          : context.localization.t("import.operationStopping");
    },
  };
}

const descriptions = {
  scan: "import.scanDescription",
  import: "import.importDescription",
  undo: "import.undoProgressDescription",
  cleanup: "import.cleanupProgressDescription",
} as const;

function scanIllustration(container: HTMLElement) {
  const { graphic, lines } = createImportPaper(container);
  const namespace = "http://www.w3.org/2000/svg";
  const beam = container.ownerDocument.createElementNS(namespace, "rect");
  for (const [name, value] of Object.entries({
    x: "16",
    y: "27",
    width: "64",
    height: "3",
    rx: "1.5",
  })) {
    beam.setAttribute(name, value);
  }
  beam.classList.add("inkbook-import-scan-beam");
  graphic.append(beam);
  return { lines, beam };
}

import { type MotionPreference, isReducedMotion } from "../../rendering/motion/transitions";
import type { DocumentSaveStatus } from "../../editor/session/session-port";
import { DocumentStatusBarContent } from "../../rendering/ui/document-status-bar-content";
import { Localization } from "../../domain/localization";
import type { WorkspaceDocumentSaveStatusSource } from "../embeds/workspace/workspace-document-status";
import { bindElementLanguage } from "../../rendering/localization/element-language";
import { createElement } from "react";

import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { setIcon } from "obsidian";

// Tight glyph bounds include the native two-unit stroke and rounded caps.
const ICONS: Readonly<Record<DocumentSaveStatus, { name: string; viewBox: string }>> = {
  saved: { name: "check", viewBox: "3 5 18 13" },
  pending: { name: "pencil", viewBox: "1 1 22 22" },
  saving: { name: "loader-circle", viewBox: "2 2 20 20" },
  failed: { name: "circle-alert", viewBox: "1 1 22 22" },
};

function renderIcon(element: HTMLElement, name: string, viewBox: string): void {
  setIcon(element, name);
  const svg = element.querySelector("svg");
  svg?.setAttribute("viewBox", viewBox);
  svg?.removeAttribute("width");
  svg?.removeAttribute("height");
}

/** Mounts one native status item and owns its React/Motion content lifetime. */
export function mountDocumentStatusBar(
  container: HTMLElement,
  source: WorkspaceDocumentSaveStatusSource,
  readPreference: () => MotionPreference = () => "system",
  localization = new Localization(),
): { dispose: () => void; refreshColors: () => void; refreshMotion: () => void } {
  const ownerWindow = container.ownerDocument.defaultView;
  const query = ownerWindow?.matchMedia?.("(prefers-reduced-motion: reduce)");
  const view = createRoot(container);
  const releaseLanguage = bindElementLanguage(container, localization);
  let disposed = false;
  let root: HTMLElement | null = null;
  let renderedStatus = "";
  let renderedLabel = "";
  let renderedMotion: MotionPreference | undefined;
  let renderedReduced: boolean | undefined;
  let renderedTitle = "";
  let paletteRevision = 0;
  let renderedPaletteRevision = -1;
  const update = (): void => {
    if (disposed) {
      return;
    }
    const current = source.current();
    const status = current?.status ?? "inactive";
    const label = localization.t(
      current === null ? "host.status.inactive" : `host.status.${current.status}`,
    );
    const title =
      current === null ? label : localization.t("host.status.title", { label, path: current.path });
    const motionPreference = readPreference();
    const reduced = isReducedMotion(motionPreference, query?.matches ?? false);
    if (
      root !== null &&
      status === renderedStatus &&
      label === renderedLabel &&
      motionPreference === renderedMotion &&
      reduced === renderedReduced &&
      paletteRevision === renderedPaletteRevision
    ) {
      if (title !== renderedTitle) {
        root.title = title;
      }
    } else {
      flushSync(() =>
        view.render(
          createElement(DocumentStatusBarContent, {
            localization,
            icon: current === null ? null : ICONS[current.status],
            label,
            motionPreference,
            paletteRevision,
            reduced,
            renderIcon,
            status,
            title,
          }),
        ),
      );
      root = container.querySelector(".inkbook-status-bar");
      renderedStatus = status;
      renderedLabel = label;
      renderedMotion = motionPreference;
      renderedReduced = reduced;
      renderedPaletteRevision = paletteRevision;
    }
    renderedTitle = title;
  };
  query?.addEventListener("change", update);
  const unsubscribe = source.subscribe(update);
  const unsubscribeLanguage = localization.subscribe(update);
  update();
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    query?.removeEventListener("change", update);
    unsubscribe();
    unsubscribeLanguage();
    releaseLanguage();
    view.unmount();
  };
  return {
    dispose,
    refreshColors: () => {
      if (disposed) {
        return;
      }
      paletteRevision += 1;
      update();
    },
    refreshMotion: update,
  };
}

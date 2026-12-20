import type { InkbookModal } from "../../dialogs/inkbook-modal";
import { menuDomWindow } from "../../menus/menu-dom";

export function mountImportDialogLayout(
  { containerEl, modalEl, contentEl }: Pick<InkbookModal, "containerEl" | "modalEl" | "contentEl">,
  signal: AbortSignal,
): MediaQueryList {
  containerEl.classList.add("inkbook-import-container");
  modalEl.classList.remove("inkbook-action-dialog");
  modalEl.classList.add("inkbook-settings-modal", "inkbook-import-dialog");
  contentEl.classList.add("inkbook-import-content");

  const compact = menuDomWindow(modalEl.ownerDocument, "import dialog").matchMedia(
    "(width <= 480px)",
  );
  const sync = (): void => {
    modalEl.classList.toggle("inkbook-import-dialog-compact", compact.matches);
  };
  sync();
  compact.addEventListener("change", sync);
  signal.addEventListener("abort", () => compact.removeEventListener("change", sync), {
    once: true,
  });
  return compact;
}

/** A keyboard selection can move behind the footer on rotation or text zoom. */
export function trackImportSelectionFocus(body: HTMLElement, files: HTMLElement): () => void {
  const Observer = body.ownerDocument.defaultView?.ResizeObserver;
  const resize =
    Observer &&
    new Observer(() => {
      const active = body.ownerDocument.activeElement;
      if (active?.matches("input:focus-visible") && files.contains(active)) {
        const row = active.closest("label");
        const target = row && row.offsetHeight <= body.clientHeight ? row : active;
        target.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    });
  resize?.observe(body);
  resize?.observe(files);
  return () => resize?.disconnect();
}

export function captureImportDialogPosition(content: HTMLElement, body: HTMLElement): () => void {
  const selector = "button, input, select, h3";
  const active = content.ownerDocument.activeElement;
  const focused = Array.from(content.querySelectorAll(selector)).findIndex(
    (control) => control === active,
  );
  const scroll = body.scrollTop;
  return () => {
    body.scrollTop = scroll;
    const target = content.querySelectorAll<HTMLElement>(selector)[focused];
    if (target?.tagName === "H3") {
      target.tabIndex = -1;
    }
    target?.focus({ preventScroll: true });
  };
}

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

export function captureImportDialogPosition(content: HTMLElement, body: HTMLElement): () => void {
  const selector = "button, input, h3";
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

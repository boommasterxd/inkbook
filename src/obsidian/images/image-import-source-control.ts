import { Platform, setIcon } from "obsidian";
import type { ImageDialogOptions } from "./image-dialog";
import { ImageImportSpinner } from "./image-import-spinner";
import type { ImageResourceV3 } from "../../domain/schema/public";
import type { Translator } from "../../domain/localization";
import { bindFileDrop } from "../dialogs/file-drop";

type SourceKind = "pdf" | "image" | "empty";

const sourceIcons: Record<SourceKind, string> = {
  pdf: "file-text",
  image: "file-image",
  empty: "image-plus",
};

/** Owns the file picker, source summary and the busy indicator. */
export class ImageImportSourceControl {
  readonly #choose: HTMLButtonElement;
  readonly #fileName: HTMLElement;
  readonly #hint: HTMLElement;
  readonly #icon: HTMLElement;
  readonly #replace: HTMLElement;
  readonly #spinner: ImageImportSpinner;
  readonly #t: Translator;
  #description: string;

  public constructor(
    private readonly dialog: { readonly contentEl: HTMLElement; readonly titleEl: HTMLElement },
    private readonly body: HTMLElement,
    options: ImageDialogOptions,
    signal: AbortSignal,
    select: (file: File | undefined) => void,
  ) {
    const { t } = options.localization;
    this.#t = t;
    const input = dialog.contentEl.createEl("input", { type: "file" });
    input.accept = ".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf";
    input.hidden = true;
    input.setAttribute("aria-label", t("images.choose"));
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        input.value = "";
        if (file !== undefined) {
          select(file);
        }
      },
      { signal },
    );
    const choose = body.createEl("button", { cls: "inkbook-image-import-source", type: "button" });
    this.#choose = choose;
    choose.addEventListener(
      "click",
      () => {
        if (choose.getAttribute("aria-disabled") !== "true") {
          input.click();
        }
      },
      { signal },
    );
    if (!Platform.isMobile) {
      bindFileDrop(choose, (files) => select(files.length === 1 ? files[0] : undefined), signal);
    }
    this.#icon = choose.createSpan({
      cls: "inkbook-image-import-source-icon",
      attr: { "aria-hidden": "true" },
    });
    setIcon(this.#icon, sourceIcons.empty);
    const copy = choose.createSpan({ cls: "inkbook-image-import-source-copy" });
    this.#fileName = copy.createSpan({
      cls: "inkbook-image-import-source-name",
      text: t(Platform.isMobile ? "images.choose" : "images.chooseOrDrop"),
    });
    this.#description = t("images.formats");
    this.#hint = copy.createSpan({
      cls: "inkbook-image-import-source-hint",
      text: this.#description,
    });
    this.#replace = choose.createSpan({
      cls: "inkbook-image-import-replace",
      text: t("images.change"),
    });
    this.#replace.hidden = true;
    this.#spinner = new ImageImportSpinner(this.#icon, options);
  }

  public select(file: File): void {
    this.#description = this.#t("images.formats");
    this.#fileName.textContent = file.name;
    this.#fileName.title = file.name;
  }

  public markSelected(
    mimeType: ImageResourceV3["mimeType"] | undefined,
    pages: number | undefined,
  ): void {
    this.#choose.dataset.selected = "true";
    this.#replace.hidden = false;
    this.#description =
      pages === undefined
        ? rasterFormat(mimeType)
        : this.#t(pages === 1 ? "images.singlePage" : "images.pageCount", { count: pages });
    this.showHint();
  }

  public showHint(hint = this.#description): void {
    this.#hint.hidden = hint === "";
    this.#hint.textContent = hint;
  }

  public setPreviewPreparing(preparing: boolean): void {
    if (preparing) {
      this.#choose.setAttribute("aria-disabled", "true");
    } else {
      this.#choose.removeAttribute("aria-disabled");
    }
  }

  public setBusy(busy: boolean, source: SourceKind): void {
    this.#choose.dataset.busy = String(busy);
    this.#fileName.hidden = busy;
    this.#replace.hidden = busy || this.#choose.dataset.selected !== "true";
    setIcon(this.#icon, busy ? "loader-circle" : sourceIcons[source]);
    this.#dock(!busy && this.#choose.dataset.selected === "true");
    this.#spinner.setActive(busy);
    // Keep focus on the picker across asynchronous preparation.
    this.setPreviewPreparing(busy);
  }

  /** Keep a single file picker and drop target, including after a replacement. */
  #dock(ready: boolean): void {
    const { titleEl } = this.dialog;
    if (ready === (this.#choose.parentElement !== this.body)) {
      return;
    }
    const restore = this.#choose.ownerDocument.activeElement === this.#choose;
    titleEl.classList.toggle("inkbook-menu-visually-hidden", ready);
    this.#hint.classList.toggle("inkbook-menu-visually-hidden", ready);
    if (ready) {
      titleEl.after(this.#choose);
    } else {
      this.body.prepend(this.#choose);
    }
    if (restore) {
      this.#choose.focus({ preventScroll: true });
    }
  }

  public dispose(): void {
    this.#spinner.dispose();
  }
}

function rasterFormat(mimeType: ImageResourceV3["mimeType"] | undefined): string {
  if (mimeType === undefined) {
    return "";
  }
  if (mimeType === "image/png") {
    return "PNG";
  }
  return mimeType === "image/webp" ? "WebP" : "JPEG";
}

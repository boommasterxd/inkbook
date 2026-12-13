import type { ImageDialogOptions } from "./image-dialog";
import { ImageImportSpinner } from "./image-import-spinner";
import type { Translator } from "../../domain/localization";
import { setIcon } from "obsidian";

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
    content: HTMLElement,
    body: HTMLElement,
    options: ImageDialogOptions,
    listen: (target: EventTarget, type: string, listener: () => void) => void,
    select: (file: File) => void,
  ) {
    const { t } = options.localization;
    this.#t = t;
    const input = content.createEl("input", { type: "file" });
    input.accept = ".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf";
    input.hidden = true;
    input.setAttribute("aria-label", t("images.choose"));
    listen(input, "change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (file !== undefined) {
        select(file);
      }
    });
    const choose = body.createEl("button", { text: "", type: "button" });
    choose.type = "button";
    this.#choose = choose;
    listen(choose, "click", () => {
      if (choose.getAttribute("aria-disabled") !== "true") {
        input.click();
      }
    });
    choose.classList.add("inkbook-image-import-source");
    this.#icon = choose.createSpan({
      cls: "inkbook-image-import-source-icon",
      attr: { "aria-hidden": "true" },
    });
    setIcon(this.#icon, sourceIcons.empty);
    const copy = choose.createSpan({ cls: "inkbook-image-import-source-copy" });
    this.#fileName = copy.createSpan({
      cls: "inkbook-image-import-source-name",
      text: t("images.choose"),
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

  public markSelected(): void {
    this.#choose.dataset.selected = "true";
    this.#replace.hidden = false;
  }

  public describe(description: string): void {
    this.#description = description;
    this.showHint();
  }

  public showHint(hint = this.#description): void {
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
    this.#spinner.setActive(busy);
    this.#choose.disabled = busy;
  }

  public dispose(): void {
    this.#spinner.dispose();
  }
}

import { type MotionPreference, TRANSITION_DURATIONS } from "../../rendering/motion/transitions";
import { type ObserveMotion, observeEffectiveMotion } from "../runtime/effective-motion";
import { IMAGE_LIMITS } from "../../domain/images/image-limits";
import { ImageImportThumbnails } from "./image-import-thumbnails";
import type { Localization } from "../../domain/localization";
import type { PdfImageSource } from "./pdf-image-source";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { parsePdfPages } from "./image-import";
import { playMenuMotion } from "../menus/feedback/menu-motion";
import { setIcon } from "obsidian";

interface PdfPagesOptions {
  readonly localization: Localization;
  readonly signal: AbortSignal;
  readonly scheduler: WorkScheduler;
  readonly readMotion: () => MotionPreference;
  readonly observeMotion?: ObserveMotion | undefined;
  readonly displayedRaster: (page: number) => HTMLImageElement | undefined;
  readonly changed: (previewPage?: number) => void;
}

/** Keeps explicit import selection separate from freely browsable, validated previews. */
export class ImageImportPages {
  public readonly element: HTMLFieldSetElement;
  public readonly navigation: HTMLElement;
  readonly #range: HTMLInputElement;
  readonly #page: HTMLInputElement;
  readonly #rangeError: PdfFieldError;
  readonly #pageError: PdfFieldError;
  readonly #previous: HTMLButtonElement;
  readonly #next: HTMLButtonElement;
  readonly #total: HTMLElement;
  readonly #thumbnails: ImageImportThumbnails;
  #pageCount: number | undefined;
  #selection: readonly number[] | undefined = [1];
  #selectionKey = "1";
  #previewPage = 1;
  #validPage = true;
  #busy = false;
  #reduced = true;

  public constructor(
    parent: HTMLElement,
    preview: HTMLElement,
    private readonly options: PdfPagesOptions,
  ) {
    const { t } = options.localization;
    this.#thumbnails = new ImageImportThumbnails(preview, {
      ...options,
      select: (page, selected) => this.#togglePage(page, selected),
    });
    this.element = parent.createEl("fieldset", { cls: "inkbook-image-import-pdf" });
    this.element.createEl("legend", {
      cls: "inkbook-menu-visually-hidden",
      text: t("images.pages"),
    });
    const label = this.element.createEl("label", { cls: "inkbook-image-field" });
    label.createSpan({ text: t("images.pages") });
    this.#range = label.createEl("input", { type: "text" });
    this.#range.maxLength = 256;
    this.#range.placeholder = "1, 3-5";
    this.#rangeError = new PdfFieldError(this.element, this.#range);
    this.element.createEl("p", {
      cls: "inkbook-image-import-pages-hint",
      text: t("images.pagesHint"),
    });
    this.navigation = preview.createDiv({ cls: "inkbook-image-import-preview-navigation" });
    const row = this.navigation.createDiv({ cls: "inkbook-image-import-page-controls" });
    this.#previous = this.#button(row, "chevron-left", t("images.previousPage"), -1);
    const value = row.createSpan({ cls: "inkbook-image-import-page-value" });
    this.#page = value.createEl("input", { type: "number", attr: { inputmode: "numeric" } });
    this.#page.min = "1";
    this.#page.setAttribute("aria-label", t("images.previewPage"));
    value.createSpan({ text: "/", attr: { "aria-hidden": "true" } });
    this.#total = value.createSpan();
    this.#next = this.#button(row, "chevron-right", t("images.nextPage"), 1);
    this.#pageError = new PdfFieldError(this.navigation, this.#page);
    const stopErrors = (): void => {
      this.#rangeError.settle();
      this.#pageError.settle();
    };
    const releaseMotion = observeEffectiveMotion(
      parent,
      options.readMotion,
      (reduced) => {
        this.#reduced = reduced;
        if (reduced) {
          stopErrors();
        }
      },
      options.observeMotion,
    );
    options.signal.addEventListener(
      "abort",
      () => {
        releaseMotion();
        stopErrors();
      },
      { once: true },
    );
    this.#listen(this.#range, "input", () => this.#readSelection(false));
    this.#listen(this.#range, "change", () => this.#changeSelection());
    this.#listen(this.#page, "input", () => this.#readPage(false));
    this.#listen(this.#page, "change", () => this.#changePage());
    this.setSource(undefined);
  }

  public get selection(): readonly number[] | undefined {
    return this.#selection;
  }
  public get page(): number {
    return this.#previewPage;
  }
  public get valid(): boolean {
    return this.#selection !== undefined && this.#validPage;
  }
  public get previewValid(): boolean {
    return this.#validPage;
  }
  public setSource(pageCount: number | undefined): void {
    this.#thumbnails.setSource(undefined);
    this.#pageCount = pageCount;
    const lastPage = Math.min(pageCount ?? 1, IMAGE_LIMITS.pdfSelectedPages);
    this.#range.value = lastPage === 1 ? "1" : `1-${lastPage}`;
    this.#selection = parsePdfPages(this.#range.value, pageCount ?? 1);
    this.#selectionKey = this.#selection.join(",");
    this.#page.value = "1";
    this.#page.max = String(pageCount ?? 1);
    this.#previewPage = 1;
    this.#validPage = true;
    this.element.hidden = pageCount === undefined || pageCount === 1;
    this.navigation.hidden = this.element.hidden;
    this.#total.textContent = this.options.localization.number(pageCount ?? 1);
    this.#page.style.setProperty("--inkbook-page-digits", `${this.#page.max.length}ch`);
    this.#rangeError.show("", true);
    this.#pageError.show("", true);
    this.#updateNavigation();
  }

  public setThumbnailSource(source: PdfImageSource): void {
    this.#thumbnails.setSource(source);
  }

  public setPreviewPreparing(preparing: boolean): void {
    this.#thumbnails.setPreviewPreparing(preparing);
  }

  public setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#range.disabled = busy;
    this.#page.disabled = busy;
    this.#updateNavigation();
  }

  #readSelection(report: boolean): boolean {
    try {
      this.#selection = parsePdfPages(this.#range.value, this.#pageCount ?? 1);
      this.#rangeError.show("", this.#reduced);
    } catch {
      this.#selection = undefined;
      if (report) {
        this.#rangeError.show(this.options.localization.t("images.failurePages"), this.#reduced);
      }
    }
    this.#updateNavigation();
    this.options.changed();
    return this.#selection !== undefined;
  }

  #changeSelection(): void {
    if (!this.#readSelection(true)) {
      return;
    }
    const key = this.#selection!.join(",");
    if (key === this.#selectionKey) {
      return;
    }
    this.#selectionKey = key;
    this.#page.value = String(this.#selection![0]);
    this.#changePage();
  }

  #readPage(report: boolean): boolean {
    const page = Number(this.#page.value);
    this.#validPage = Number.isInteger(page) && page >= 1 && page <= (this.#pageCount ?? 1);
    if (this.#validPage || report) {
      this.#pageError.show(
        this.#validPage
          ? ""
          : this.options.localization.t("images.failurePreviewPage", {
              count: this.#pageCount ?? 1,
            }),
        this.#reduced,
      );
    }
    this.options.changed();
    return this.#validPage;
  }

  #changePage(): void {
    if (!this.#readPage(true)) {
      return;
    }
    this.#previewPage = Number(this.#page.value);
    this.options.changed(this.#previewPage);
    this.#updateNavigation();
  }

  #goToPage(page: number): void {
    this.#page.value = String(page);
    this.#changePage();
  }

  #togglePage(page: number, selected: boolean): void {
    const current = this.#selection;
    if (current === undefined) {
      return;
    }
    const next = selected ? [...current, page] : current.filter((number) => number !== page);
    if (selected) {
      next.sort((left, right) => left - right);
    }
    if (next.length === 0 || next.length > IMAGE_LIMITS.pdfSelectedPages) {
      return;
    }
    this.#selection = next;
    this.#selectionKey = next.join(",");
    this.#range.value = next.join(", ");
    this.#updateNavigation();
    this.options.changed();
  }

  #updateNavigation(): void {
    const active = this.navigation.ownerDocument.activeElement;
    this.#previous.disabled = this.#busy || this.#previewPage <= 1;
    this.#next.disabled = this.#busy || this.#previewPage >= (this.#pageCount ?? 1);
    if (this.#previous.disabled && !this.#next.disabled && active === this.#previous) {
      this.#next.focus({ preventScroll: true });
    }
    if (this.#next.disabled && !this.#previous.disabled && active === this.#next) {
      this.#previous.focus({ preventScroll: true });
    }
    this.#thumbnails.update(this.#previewPage, this.#selection, this.#busy);
  }

  #button(parent: HTMLElement, icon: string, label: string, step: number): HTMLButtonElement {
    const button = parent.createEl("button", {
      cls: "clickable-icon inkbook-image-import-page-action",
      type: "button",
    });
    button.setAttribute("aria-label", label);
    button.title = label;
    setIcon(button, icon);
    button.querySelector("svg")?.setAttribute("aria-hidden", "true");
    this.#listen(button, "click", () => this.#goToPage(this.#previewPage + step));
    return button;
  }

  #listen(target: HTMLElement, type: string, callback: () => void): void {
    target.addEventListener(
      type,
      () => {
        if (!this.#busy) {
          callback();
        }
      },
      { signal: this.options.signal },
    );
  }
}

class PdfFieldError {
  readonly #error: HTMLElement;
  #message = "";
  #cancel: (() => void) | undefined;

  public constructor(
    parent: HTMLElement,
    private readonly field: HTMLInputElement,
  ) {
    this.#error = parent.createEl("p", {
      cls: "inkbook-settings-control-error inkbook-image-import-field-error",
    });
    this.#error.id = `inkbook-pdf-error-${crypto.randomUUID()}`;
    this.#error.setAttribute("role", "alert");
    this.#error.hidden = true;
  }

  public show(message: string, reduced: boolean): void {
    if (message === this.#message) {
      if (reduced) {
        this.settle();
      }
      return;
    }
    const error = this.#error;
    const visible = message !== "";
    const opacity =
      this.#cancel === undefined || error.hidden
        ? undefined
        : error.ownerDocument.defaultView?.getComputedStyle(error).opacity;
    this.settle();
    this.#message = message;
    if (visible) {
      error.hidden = false;
      error.removeAttribute("aria-hidden");
      this.field.setAttribute("aria-describedby", error.id);
      this.field.setAttribute("aria-invalid", "true");
      error.textContent = message;
    } else {
      error.setAttribute("aria-hidden", "true");
      this.field.removeAttribute("aria-describedby");
      this.field.removeAttribute("aria-invalid");
    }
    if (reduced) {
      this.settle();
      return;
    }
    this.#cancel = playMenuMotion(
      error,
      { opacity: [opacity ?? (visible ? 0 : 1), visible ? 1 : 0] },
      TRANSITION_DURATIONS.fallback,
      () => {
        this.#cancel = undefined;
        this.settle();
      },
    );
  }

  public settle(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#error.style.removeProperty("opacity");
    if (this.#message === "") {
      this.#error.textContent = "";
      this.#error.hidden = true;
    }
  }
}

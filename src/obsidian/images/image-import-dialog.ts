import { ImageDialog, type ImageImportDialogOptions } from "./image-dialog";
import { ImageImportError, imageImportErrorMessage } from "./image-import-error";
import { ImageImportPreparations, type PreparedImportImage } from "./image-import-preparations";
import {
  ImageImportResolutionControl,
  imageResolutionDescription,
} from "./image-import-resolution-control";
import { type PdfImageSource, openPdfImageSource } from "./pdf-image-source";
import { ImageImportPages } from "./image-import-pages";
import { ImageImportReviewLayout } from "./image-import-review-layout";
import { ImageImportSourceControl } from "./image-import-source-control";
import { ImageImportStaging } from "./image-import-staging";
import { ImagePlacementPreview } from "./image-placement-preview";
import type { ImageResourceV3 } from "../../domain/schema/public";
import { Platform } from "obsidian";
import { imageImportResolution } from "../../domain/images/image-import-resolution";
import { readImageSource } from "./image-import";

export function openImageImportDialog(options: ImageImportDialogOptions): Promise<void> {
  if (options.signal?.aborted === true) {
    return Promise.resolve();
  }
  return new Promise((resolve) => new ImageImportDialog(options, resolve).open());
}

class ImageImportDialog extends ImageDialog<void, ImageImportDialogOptions> {
  readonly #prepared = new ImageImportPreparations();
  #pdf: PdfImageSource | undefined;
  #preview: ImageResourceV3 | undefined;
  #previewPage = 1;
  #previewQuality = "high";
  #rasterBytes: Uint8Array<ArrayBuffer> | undefined;
  #busy = false;
  #refreshing = false;
  #generation = 0;
  #body!: HTMLElement;
  #source!: ImageImportSourceControl;
  #review!: ImageImportReviewLayout;
  #insert!: HTMLButtonElement;
  #footer!: HTMLElement;
  #placementPreview!: ImagePlacementPreview;
  #status!: HTMLElement;
  #error!: HTMLElement;
  #resizeWarning!: HTMLElement;
  #resizeWarningText!: HTMLElement;
  #caption!: HTMLElement;
  #details!: HTMLElement;
  #dpi!: HTMLElement;
  #pdfPages!: ImageImportPages;
  #quality!: HTMLSelectElement;
  #resolution!: ImageImportResolutionControl;
  #placement!: HTMLElement;
  #pageWidth!: HTMLInputElement;

  protected build(): void {
    const { t } = this.options.localization;
    this.setTitle(t("images.import"));
    this.modalEl.classList.add("inkbook-image-import-surface");
    this.contentEl.classList.add("inkbook-image-import-content");
    this.#body = this.contentEl.createDiv({ cls: "inkbook-image-import-body" });
    this.#source = new ImageImportSourceControl(
      this,
      this.#body,
      this.options,
      this.abort.signal,
      (file) => {
        if (file === undefined) {
          this.resizeDialog(() => this.#showMessage(t("images.chooseOne")));
        } else {
          void this.#select(file);
        }
      },
    );
    this.#error = this.#body.createEl("p", {
      cls: "inkbook-image-import-error inkbook-settings-control-error",
    });
    this.#error.setAttribute("role", "alert");
    this.#footer = this.contentEl.createDiv({ cls: "inkbook-image-import-footer" });
    this.#review = new ImageImportReviewLayout(
      this.#body,
      this.modalEl,
      this.#footer,
      this.options,
      this.abort.signal,
    );
    this.#placementPreview = new ImagePlacementPreview(this.#review.figure, this.options);
    this.#buildPdfFields();
    this.#buildResolution();
    const { caption, details, dpi } = this.#review.addCaption();
    this.#caption = caption;
    this.#details = details;
    this.#dpi = dpi;
    const { field, input } = this.#review.addPlacement(
      this.options.localization,
      this.#placementPreview.diagram,
    );
    this.#placement = field;
    this.#pageWidth = input;
    this.listen(input, "change", () => this.#placementPreview.setPlacement(input.checked));
    const warning = this.#review.addResizeWarning();
    this.#resizeWarning = warning.element;
    this.#resizeWarningText = warning.text;
    this.#status = this.contentEl.createEl("p", { cls: "inkbook-menu-visually-hidden" });
    this.#status.setAttribute("role", "status");
    this.#status.setAttribute("aria-live", "polite");
    this.#footer.hidden = !Platform.isPhone;
    const actions = this.#footer.createDiv({ cls: "inkbook-dialog-actions" });
    this.action(actions, t("images.cancel"), () => this.close());
    this.#insert = this.action(actions, t("images.insert"), () => {
      void this.#commit();
    });
    this.#insert.classList.add("mod-cta");
    this.#insert.disabled = true;
    this.#insert.hidden = true;
  }

  #buildPdfFields(): void {
    this.#pdfPages = new ImageImportPages(this.#review.pageRange, {
      localization: this.options.localization,
      scheduler: this.options.scheduler,
      feedback: this.#review.feedback,
      readMotion: this.options.readMotion,
      displayedRaster: (page) =>
        page === this.#previewPage && this.#preview !== undefined
          ? this.#placementPreview.raster
          : undefined,
      ...(this.options.observeMotion ? { observeMotion: this.options.observeMotion } : {}),
      signal: this.abort.signal,
      changed: (page) => {
        this.#updateInsert();
        if (page !== undefined) {
          void this.#refreshPreview();
        }
      },
    });
    this.#review.connectPages(this.#pdfPages);
  }

  #buildResolution(): void {
    this.#resolution = new ImageImportResolutionControl(
      this.#review.controls,
      this.options.localization,
    );
    this.#quality = this.#resolution.select;
    this.listen(this.#quality, "change", () => {
      void this.#refreshPreview();
    });
  }

  async #select(file: File): Promise<void> {
    if (this.#busy || this.#refreshing || this.abort.signal.aborted) {
      return;
    }
    this.resizeDialog(() => {
      this.#setBusy(true);
      this.#prepared.clear();
      this.#preview = undefined;
      this.#rasterBytes = undefined;
      this.#pdfPages.setSource(undefined);
      this.#placementPreview.clear();
      this.#review.resetPanel();
      this.#placement.hidden = true;
      this.#resolution.element.hidden = true;
      this.#resizeWarning.hidden = true;
      this.#resizeWarningText.textContent = "";
      this.#source.select(file);
    });
    const generation = ++this.#generation;
    try {
      await this.#pdf?.dispose();
      this.#pdf = undefined;
      const bytes = await readImageSource(file, this.abort.signal);
      if (String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") {
        this.#pdf = await openPdfImageSource(bytes, this.abort.signal);
        this.#pdfPages.setSource(this.#pdf.pageCount);
        this.#pdfPages.setThumbnailSource(this.#pdf);
      } else {
        this.#rasterBytes = bytes;
      }
      this.#previewPage = 1;
      this.#previewQuality = this.#quality.value;
      const prepared = await this.#prepare(1);
      if (this.abort.signal.aborted) {
        return;
      }
      this.resizeDialog(() => this.#showPreview(prepared));
    } catch (error) {
      if (
        this.#pdf === undefined &&
        !(error instanceof ImageImportError && error.reason === "encodedSize")
      ) {
        this.#rasterBytes = undefined;
      }
      this.resizeDialog(() => this.#showError(error));
    } finally {
      if (generation === this.#generation) {
        this.resizeDialog(() => this.#setBusy(false));
      }
    }
  }

  #rasterOptions() {
    const profile = imageImportResolution(this.#quality.value);
    return {
      document: this.contentEl.ownerDocument,
      scheduler: this.options.scheduler,
      signal: this.abort.signal,
      scale: profile.dpi / 72,
      maximumPixels: profile.maximumPixels,
    };
  }

  #prepare(page: number, inserting = false): Promise<PreparedImportImage> {
    this.abort.signal.throwIfAborted();
    const options = this.#rasterOptions();
    return this.#pdf === undefined
      ? this.#prepared.raster(this.#rasterBytes!, options)
      : this.#prepared.pdf(this.#pdf, page, options, inserting);
  }

  async #refreshPreview(): Promise<void> {
    if (this.#busy || this.#refreshing || !this.#needsPreview()) {
      return;
    }
    this.#setRefreshing(true);
    try {
      // Keep one foreground render in flight and publish only the latest requested view.
      while (this.#needsPreview()) {
        const { page } = this.#pdfPages;
        const quality = this.#quality.value;
        try {
          // oxlint-disable-next-line no-await-in-loop -- The next request depends on changes made during this render.
          const prepared = await this.#prepare(page);
          if (!this.#matchesPreviewRequest(page, quality)) {
            continue;
          }
          this.#previewPage = page;
          this.#previewQuality = quality;
          this.#showPreview(prepared);
        } catch (error) {
          if (!this.#matchesPreviewRequest(page, quality)) {
            continue;
          }
          this.#preview = undefined;
          this.#showError(error);
          break;
        }
      }
    } finally {
      this.#setRefreshing(false);
    }
  }

  #needsPreview(): boolean {
    return (
      !this.abort.signal.aborted &&
      (this.#pdf !== undefined || this.#rasterBytes !== undefined) &&
      this.#pdfPages.previewValid &&
      (this.#preview === undefined ||
        !this.#matchesPreviewRequest(this.#previewPage, this.#previewQuality))
    );
  }

  #matchesPreviewRequest(page: number, quality: string): boolean {
    return (
      !this.abort.signal.aborted &&
      this.#pdfPages.previewValid &&
      this.#pdfPages.page === page &&
      this.#quality.value === quality
    );
  }

  #setRefreshing(refreshing: boolean): void {
    if (this.abort.signal.aborted) {
      return;
    }
    this.#refreshing = refreshing;
    this.#pdfPages.setPreviewPreparing(refreshing);
    this.#review.figure.setAttribute("aria-busy", String(refreshing));
    this.#source.setPreviewPreparing(refreshing);
    if (refreshing) {
      this.#error.textContent = "";
    }
    this.#status.textContent = refreshing ? this.options.localization.t("images.preparing") : "";
    this.#updateInsert();
  }

  #showPreview({ resource, resizedFrom, resolution }: PreparedImportImage): void {
    if (this.abort.signal.aborted) {
      return;
    }
    this.#preview = resource;
    this.#review.setReview(this.#reviewMode());
    this.#resolution.show(this.#pdf?.pageCount);
    const { details, dpi, warning } = imageResolutionDescription(
      this.options.localization.t,
      resource,
      { resizedFrom, resolution },
    );
    this.#resizeWarning.hidden = warning === "";
    this.#resizeWarningText.textContent = warning;
    this.#details.textContent = details;
    this.#dpi.textContent = dpi;
    this.#dpi.hidden = dpi === "";
    this.#source.markSelected(resource.mimeType, this.#pdf?.pageCount);
    this.#placementPreview.show(
      resource,
      this.#pdf === undefined ? "image" : "pdf",
      this.#pageWidth.checked,
    );
    this.#caption.hidden = false;
    this.#review.figure.hidden = false;
    this.#placement.hidden = false;
  }

  #reviewMode() {
    if (this.#pdf === undefined) {
      return "standard";
    }
    return this.#pdf.pageCount === 1 ? "single-page" : "pdf-pages";
  }

  async #commit(): Promise<void> {
    if (
      this.#busy ||
      this.#refreshing ||
      this.#preview === undefined ||
      this.abort.signal.aborted
    ) {
      return;
    }
    if (this.#pdf !== undefined && !this.#pdfPages.valid) {
      return;
    }
    const restoreFocus = this.#insert.ownerDocument.activeElement === this.#insert;
    this.#setBusy(true);
    try {
      const staging = new ImageImportStaging(
        this.#pdf === undefined ? undefined : this.options.retainedResources,
      );
      if (this.#pdf === undefined) {
        staging.add(this.#preview);
      } else {
        await this.#stagePdfPages(staging, this.#preview);
      }
      this.abort.signal.throwIfAborted();
      const status = await this.options.submit(
        {
          resources: staging.resources,
          source: this.#pdf === undefined ? "image" : "pdf",
          ...(this.#pageWidth.checked ? { placement: "page-width-locked" } : {}),
        },
        this.abort.signal,
      );
      if (status === "committed") {
        this.close();
      } else if (!this.abort.signal.aborted) {
        this.#showMessage(
          this.options.localization.t(
            status === "capacity" ? "images.failureCapacity" : "images.failureUnavailable",
          ),
        );
      }
    } catch (error) {
      this.#showError(error);
    } finally {
      this.#setBusy(false);
      if (
        restoreFocus &&
        !this.abort.signal.aborted &&
        this.#insert.ownerDocument.activeElement === this.#insert.ownerDocument.body
      ) {
        this.#insert.focus({ preventScroll: true });
      }
    }
  }

  async #stagePdfPages(staging: ImageImportStaging, preview: ImageResourceV3): Promise<void> {
    const pages = this.#pdfPages.selection!;
    for (const [index, page] of pages.entries()) {
      this.abort.signal.throwIfAborted();
      this.#status.textContent = this.options.localization.t("images.preparingPage", {
        page,
        index: index + 1,
        total: pages.length,
      });
      this.#source.showHint(this.#status.textContent);
      let resource = preview;
      if (page !== this.#previewPage || this.#quality.value !== this.#previewQuality) {
        // oxlint-disable-next-line no-await-in-loop -- The PDF rasterizer permits one page at a time.
        ({ resource } = await this.#prepare(page, true));
      }
      this.abort.signal.throwIfAborted();
      staging.add(resource);
    }
  }

  #showError(error: unknown): void {
    if (!this.abort.signal.aborted) {
      if (this.#preview === undefined) {
        this.#placementPreview.clear();
        this.#resizeWarning.hidden = true;
        this.#resizeWarningText.textContent = "";
        this.#review.figure.hidden = true;
        this.#caption.hidden = true;
        if (this.#pdf !== undefined || this.#rasterBytes !== undefined) {
          this.#resolution.show(this.#pdf?.pageCount);
          this.#review.setReview(this.#reviewMode());
          this.#review.showRecovery();
        } else {
          this.#review.setReview(undefined);
        }
        this.#placement.hidden = true;
        this.#source.markSelected(undefined, this.#pdf?.pageCount);
      }
      this.#showMessage(this.options.localization.t(imageImportErrorMessage(error)));
    }
  }

  #showMessage(message: string): void {
    this.#error.textContent = message;
    this.#body.scrollTop = 0;
  }

  #setBusy(busy: boolean): void {
    if (this.abort.signal.aborted) {
      return;
    }
    this.#busy = busy;
    this.#review.setBusy(busy);
    this.#body.setAttribute("aria-busy", String(busy));
    this.#body.dataset.preparing = String(busy);
    if (this.#pdf !== undefined) {
      this.#source.setBusy(busy, "pdf");
    } else {
      this.#source.setBusy(busy, this.#preview === undefined ? "empty" : "image");
    }
    this.#updateInsert();
    this.#pdfPages.setBusy(busy);
    for (const input of [this.#quality, this.#pageWidth]) {
      input.disabled = busy;
    }
    this.#status.textContent = busy ? this.options.localization.t("images.preparing") : "";
    this.#source.showHint(busy ? this.#status.textContent : undefined);
    if (busy) {
      this.#error.textContent = "";
    }
  }

  #updateInsert(): void {
    const { t } = this.options.localization;
    const pages = this.#pdfPages.selection;
    if (this.#pdf === undefined) {
      this.#insert.textContent = t("images.insert");
    } else if (pages === undefined) {
      this.#insert.textContent = t("images.insertSelectedPages");
    } else {
      this.#insert.textContent = t(
        pages.length === 1 ? "images.insertPage" : "images.insertPages",
        {
          count: pages.length,
        },
      );
    }
    this.#insert.hidden = this.#preview === undefined && this.modalEl.dataset.review === undefined;
    this.#footer.hidden = !Platform.isPhone && this.#insert.hidden && !this.#busy;
    this.#insert.disabled =
      this.#busy ||
      this.#refreshing ||
      this.#preview === undefined ||
      (this.#pdf !== undefined && !this.#pdfPages.valid);
  }

  protected override get phoneContentScroll(): HTMLElement {
    return this.#body;
  }

  protected override onClosing(): void {
    this.#prepared.clear();
    this.#source?.dispose();
    super.onClosing();
    void this.#pdf?.dispose().catch(() => undefined);
    this.#pdf = undefined;
  }

  public override onClose(): void {
    this.#prepared.clear();
    this.#source?.dispose();
    this.#placementPreview?.dispose();
    void this.#pdf?.dispose().catch(() => undefined);
    this.#pdf = undefined;
    this.#rasterBytes = undefined;
    this.#preview = undefined;
    super.onClose();
  }
}

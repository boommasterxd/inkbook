import { Platform, setIcon } from "obsidian";
import type { ImageImportDialogOptions } from "./image-dialog";
import type { ImageImportPages } from "./image-import-pages";
import type { Localization } from "../../domain/localization";
import { SettingsPanelMotion } from "../settings/settings-panel-motion";

type Section = "pages" | "options";
type Review = "single-page" | "standard" | "pdf-pages";

/** A stable preview and footer share one expandable area for infrequent controls. */
export class ImageImportReviewLayout {
  public readonly figure: HTMLElement;
  public readonly controls: HTMLElement;
  public readonly pageRange: HTMLElement;
  public readonly feedback: HTMLElement;
  readonly #tools: HTMLElement;
  readonly #panel: HTMLElement;
  readonly #motion: SettingsPanelMotion;
  readonly #pagesButton: HTMLButtonElement;
  readonly #optionsButton: HTMLButtonElement;
  readonly #optionsIcon: HTMLElement;
  #opened: Section | undefined;
  #pages: ImageImportPages | undefined;

  public constructor(
    private readonly body: HTMLElement,
    private readonly surface: HTMLElement,
    footer: HTMLElement,
    options: ImageImportDialogOptions,
    private readonly signal: AbortSignal,
  ) {
    const { t } = options.localization;
    this.figure = body.createEl("figure", { cls: "inkbook-image-import-figure" });
    this.figure.hidden = true;
    this.#panel = body.createDiv({ cls: "inkbook-image-import-panel" });
    this.#panel.hidden = true;
    this.#panel.inert = true;
    this.pageRange = this.#section(t("images.choosePages"));
    this.controls = this.#section(t("images.options"));
    this.#motion = new SettingsPanelMotion(this.#panel, options.readMotion, options.observeMotion);
    this.feedback = body.createDiv({ cls: "inkbook-image-import-feedback" });
    this.#tools = footer.createDiv({ cls: "inkbook-image-import-tools" });
    this.#tools.hidden = true;
    this.#pagesButton = this.#tool("pages", "layout-grid", t("images.pagePicker")).button;
    const settings = this.#tool("options", "sliders-horizontal", t("images.options"));
    this.#optionsButton = settings.button;
    this.#optionsIcon = settings.glyph;
    signal.addEventListener("abort", () => this.#motion.dispose(), { once: true });
  }

  #section(name: string): HTMLElement {
    const section = this.#panel.createEl("section", { cls: "inkbook-image-import-controls" });
    section.hidden = true;
    section.id = `inkbook-import-options-${crypto.randomUUID()}`;
    section.setAttribute("aria-label", name);
    return section;
  }

  #tool(key: Section, icon: string, label: string) {
    const target = key === "pages" ? this.pageRange : this.controls;
    const button = this.#tools.createEl("button", {
      cls: "inkbook-image-import-tool",
      type: "button",
      attr: { "aria-controls": target.id, "aria-expanded": "false" },
    });
    const glyph = button.createSpan({ attr: { "aria-hidden": "true" } });
    setIcon(glyph, icon);
    button.createSpan({ text: label });
    button.addEventListener(
      "click",
      (event) => {
        const open = this.#opened !== key;
        this.#expand(open ? key : undefined);
        if (open && event.detail === 0) {
          if (key === "pages") {
            this.#pages?.focusRange();
          } else {
            target.querySelector("select")?.focus();
          }
        }
      },
      { signal: this.signal },
    );
    return { button, glyph };
  }

  public connectPages(pages: ImageImportPages): void {
    this.#pages = pages;
    this.#optionsButton.before(pages.navigation);
  }

  #expand(key: Section | undefined): void {
    if (key === this.#opened) {
      return;
    }
    const previous = this.#opened;
    this.#opened = key;
    this.#pagesButton.setAttribute("aria-expanded", String(key === "pages"));
    this.#optionsButton.setAttribute("aria-expanded", String(key === "options"));
    this.#pages?.setExpanded(key === "pages");
    if (key === undefined) {
      this.#motion.setExpanded(false);
      return;
    }
    const update = (): void => {
      this.pageRange.hidden = key !== "pages";
      this.controls.hidden = key !== "options";
    };
    if (previous === undefined) {
      update();
      this.#motion.setExpanded(true);
    } else {
      this.#motion.updateContent(update);
    }
  }

  public addPlacement(localization: Localization, diagram: HTMLElement) {
    const field = this.controls.createEl("label", { cls: "inkbook-image-import-placement" });
    field.hidden = true;
    field.append(diagram);
    const id = `inkbook-image-placement-${crypto.randomUUID()}`;
    const title = field.createSpan({
      text: localization.t("images.pageWidthLocked"),
      attr: { id },
    });
    const control = field.createSpan({ cls: "inkbook-menu-switch" });
    const input = control.createEl("input", { type: "checkbox" });
    control.createSpan({ cls: "inkbook-menu-switch-track" }).createSpan({
      cls: "inkbook-menu-switch-thumb",
    });
    const hint = field.createSpan({
      cls: "inkbook-image-import-placement-hint",
      text: localization.t("images.pageWidthLockedHint"),
      attr: { id: `${id}-hint` },
    });
    input.setAttribute("aria-labelledby", title.id);
    input.setAttribute("aria-describedby", hint.id);
    const status = this.#optionsButton.createSpan({
      cls: "inkbook-menu-visually-hidden",
      text: localization.t("images.lockedBackground"),
    });
    status.hidden = true;
    input.addEventListener(
      "change",
      () => {
        status.hidden = !input.checked;
        setIcon(this.#optionsIcon, input.checked ? "lock" : "sliders-horizontal");
      },
      { signal: this.signal },
    );
    return { field, input };
  }

  public addCaption() {
    const caption = this.controls.createDiv({ cls: "inkbook-image-import-preview-metadata" });
    const details = caption.createSpan();
    const dpi = caption.createSpan();
    dpi.hidden = true;
    return { caption, details, dpi };
  }

  public addResizeWarning() {
    const element = this.feedback.createEl("p", {
      cls: "inkbook-image-import-resize-warning inkbook-settings-validation-visual",
      attr: { role: "status", "aria-live": "polite" },
    });
    element.hidden = true;
    const icon = element.createSpan({
      cls: "inkbook-image-import-warning-icon",
      attr: { "aria-hidden": "true" },
    });
    setIcon(icon, "triangle-alert");
    return { element, text: element.createSpan() };
  }

  public setReview(mode: Review | undefined): void {
    if (this.surface.dataset.review === mode) {
      return;
    }
    this.#expand(undefined);
    if (mode === undefined) {
      delete this.surface.dataset.review;
      this.figure.hidden = true;
      this.body.scrollTop = 0;
    } else {
      this.surface.dataset.review = mode;
    }
    this.#pagesButton.hidden = mode !== "pdf-pages";
    this.surface.classList.toggle(
      "inkbook-phone-image-review",
      Platform.isPhone && mode !== undefined,
    );
  }

  public resetPanel(): void {
    this.#expand(undefined);
    this.body.scrollTop = 0;
  }

  public showRecovery(): void {
    this.#expand("options");
  }

  public setBusy(busy: boolean): void {
    this.#tools.hidden = busy || this.surface.dataset.review === undefined;
  }
}

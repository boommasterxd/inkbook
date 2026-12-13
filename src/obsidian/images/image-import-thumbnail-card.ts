/** A recycled page card with its own pointer and keyboard selection semantics. */
export class ImageImportThumbnailCard {
  public page = 0;
  public readonly element: HTMLLabelElement;
  public readonly image: HTMLElement;
  public readonly selection: HTMLInputElement;
  readonly #number: HTMLElement;

  public constructor(
    parent: HTMLElement,
    signal: AbortSignal,
    select: (page: number, selected: boolean) => void,
  ) {
    const element = parent.createEl("label", { cls: "inkbook-image-import-thumbnail" });
    this.element = element;
    this.image = element.createSpan({
      cls: "inkbook-image-import-thumbnail-image",
      attr: { "aria-hidden": "true" },
    });
    const row = element.createSpan({ cls: "inkbook-image-import-thumbnail-selection" });
    const selection = row.createEl("input", { type: "checkbox" });
    this.selection = selection;
    this.#number = row.createSpan({ attr: { "aria-hidden": "true" } });
    let pressedPage = 0;
    element.addEventListener(
      "pointerdown",
      () => {
        pressedPage = this.page;
      },
      { signal },
    );
    element.addEventListener(
      "click",
      (event) => {
        if (
          selection.getAttribute("aria-disabled") === "true" ||
          (event.detail > 0 && pressedPage !== 0 && pressedPage !== this.page)
        ) {
          event.preventDefault();
        }
      },
      { signal },
    );
    selection.addEventListener(
      "change",
      () => {
        if (selection.getAttribute("aria-disabled") !== "true" && !selection.disabled) {
          select(this.page, selection.checked);
        }
      },
      { signal },
    );
  }

  public assign(page: number, label: string, startPercent: number, widthPercent: number): void {
    this.element.hidden = false;
    this.page = page;
    this.element.style.marginInlineStart = `${startPercent}%`;
    this.element.style.inlineSize = `${widthPercent}%`;
    this.selection.setAttribute("aria-label", label);
    this.element.title = label;
    this.#number.textContent = String(page);
  }

  public setSelection(current: boolean, selected: boolean, disabled: boolean): void {
    if (current) {
      this.selection.setAttribute("aria-current", "page");
    } else {
      this.selection.removeAttribute("aria-current");
    }
    if (this.selection.checked !== selected) {
      this.selection.checked = selected;
    }
    setThumbnailControlDisabled(this.selection, disabled);
  }
}

export function setThumbnailControlDisabled(
  button: HTMLButtonElement | HTMLInputElement,
  disabled: boolean,
): void {
  const value = String(disabled);
  if (button.getAttribute("aria-disabled") !== value) {
    button.setAttribute("aria-disabled", value);
  }
}

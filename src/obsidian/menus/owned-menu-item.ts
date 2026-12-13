import type { MenuItemPort } from "./menu-ports";

import { setIcon } from "obsidian";

export class OwnedMenuItem implements MenuItemPort {
  public title: string | DocumentFragment = "";
  #titleElement: HTMLElement | undefined;

  public renderTitle(element: HTMLElement): void {
    this.#titleElement = element;
    element.replaceChildren();
    if (typeof this.title === "string") {
      element.textContent = this.title;
    } else {
      element.append(this.title.cloneNode(true));
    }
  }
  public icon = "";
  public checked: boolean | null = null;
  public disabled = false;
  public warning = false;
  public label = false;
  public keepOpen = false;
  public callback: ((event: unknown) => void) | undefined;
  public highlightCallback: ((active: boolean) => void) | undefined;

  public setTitle(title: string): this {
    this.title = title;
    if (this.#titleElement !== undefined) {
      this.renderTitle(this.#titleElement);
    }
    return this;
  }
  public setTitleFragment(title: DocumentFragment): this {
    this.title = title;
    if (this.#titleElement !== undefined) {
      this.renderTitle(this.#titleElement);
    }
    return this;
  }
  public setIcon(icon: string): this {
    this.icon = icon;
    return this;
  }
  public setChecked(checked: boolean | null): this {
    this.checked = checked;
    return this;
  }
  public setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }
  public setWarning(warning: boolean): this {
    this.warning = warning;
    return this;
  }
  public setIsLabel(label: boolean): this {
    this.label = label;
    return this;
  }
  public setKeepOpen(keepOpen: boolean): this {
    this.keepOpen = keepOpen;
    return this;
  }
  public onClick(callback: (event: unknown) => void): this {
    this.callback = callback;
    return this;
  }
  public onHighlight(callback: (active: boolean) => void): this {
    this.highlightCallback = callback;
    return this;
  }
}

export function renderOwnedMenuItems(
  container: HTMLElement,
  items: readonly (OwnedMenuItem | null)[],
  activate: (item: OwnedMenuItem, event: Event) => void,
): HTMLElement[] {
  const buttons: HTMLElement[] = [];
  for (const item of items) {
    if (item === null) {
      if (!container.lastElementChild?.classList.contains("inkbook-owned-menu-item")) {
        continue;
      }
      container
        .createDiv({ cls: "inkbook-owned-menu-separator" })
        .setAttribute("role", "separator");
      continue;
    }
    const row = container.createDiv({ cls: "inkbook-owned-menu-item" });
    row.dataset.disabled = String(item.disabled);
    row.dataset.warning = String(item.warning);
    row.dataset.label = String(item.label);
    const itemRole = item.checked === null ? "menuitem" : "menuitemcheckbox";
    row.setAttribute("role", item.label ? "presentation" : itemRole);
    if (item.checked !== null) {
      row.setAttribute("aria-checked", String(item.checked));
    }
    if (item.disabled) {
      row.setAttribute("aria-disabled", "true");
    }
    if (item.icon !== "") {
      setIcon(row.createDiv({ cls: "inkbook-owned-menu-icon" }), item.icon);
    }
    const title = row.createDiv({ cls: "inkbook-owned-menu-title" });
    item.renderTitle(title);
    if (item.checked === true) {
      setIcon(row.createDiv({ cls: "inkbook-owned-menu-check" }), "check");
    }
    if (item.disabled || item.label) {
      continue;
    }
    row.tabIndex = -1;
    row.addEventListener("click", (event) => activate(item, event));
    if (item.highlightCallback !== undefined) {
      row.addEventListener("focus", () => {
        if (row.isConnected) {
          item.highlightCallback?.(true);
        }
      });
      row.addEventListener("focusout", () => {
        if (row.isConnected) {
          item.highlightCallback?.(false);
        }
      });
    }
    row.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse") {
        row.focus({ preventScroll: true });
      }
    });
    buttons.push(row);
  }
  if (container.lastElementChild?.getAttribute("role") === "separator") {
    container.lastElementChild.remove();
  }
  return buttons;
}

export function navigateOwnedMenu(
  event: KeyboardEvent,
  buttons: readonly HTMLElement[],
  activate: (button: HTMLElement) => void,
): boolean {
  const index = buttons.findIndex((button) => button === button.ownerDocument.activeElement);
  let next: number;
  switch (event.key) {
    case "ArrowDown":
      next = (index + 1) % buttons.length;
      break;
    case "ArrowUp":
      next = (index <= 0 ? buttons.length : index) - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = buttons.length - 1;
      break;
    case "Enter":
    case " ":
      if (index >= 0) {
        activate(buttons[index]!);
      }
      return true;
    default:
      return false;
  }
  buttons[next]?.focus({ preventScroll: true });
  buttons[next]?.scrollIntoView({ block: "nearest" });
  return true;
}

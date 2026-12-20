import { type Setting, type SettingDefinitionGroup, type ToggleComponent, setIcon } from "obsidian";

export type InkbookSettingActionTone = "caution" | "danger";

export interface SettingsRow {
  readonly control: HTMLElement;
  readonly info: HTMLElement;
  readonly row: HTMLElement;
}

export interface SettingsRowOptions {
  readonly className?: string;
  readonly description?: string;
  readonly name: string;
}

let nextVisualHeading = 0;

export function settingsGroupIdentity(
  definition: Pick<SettingDefinitionGroup, "cls" | "heading">,
): string {
  if ("settingsIdentity" in definition && typeof definition.settingsIdentity === "string") {
    return definition.settingsIdentity;
  }
  return JSON.stringify([definition.cls ?? null, definition.heading ?? null]);
}

/** Keep the tab stop and announced state on the same control, including after a failed save. */
export function bindSettingToggle(
  toggle: ToggleComponent,
  name: string,
  description: HTMLElement | undefined,
  commit: (value: boolean) => void,
): (value: boolean) => void {
  const label = nativeSettingLabel(toggle.toggleEl);
  const control = label?.control ?? toggle.toggleEl;
  control.setAttribute("aria-label", name);
  if (description?.textContent) {
    description.id ||= `inkbook-setting-description-${++nextVisualHeading}`;
    control.setAttribute("aria-describedby", description.id);
  }
  // Obsidian can create a control in the main window and adopt it into Settings.
  const checkbox =
    "checked" in control && control.matches('input[type="checkbox"]') ? control : null;
  if (label && checkbox) {
    label.classList.add("inkbook-setting-toggle");
    label.tabIndex = -1;
    checkbox.tabIndex = 0;
  }
  // Obsidian can update the visual switch without changing the native checked state.
  const reflect = (value: boolean): void => {
    if (checkbox) {
      checkbox.checked = value;
    }
  };
  // The host also fires onChange during setValue. Restoring is never a user edit.
  let restoring = false;
  toggle.onChange((value) => {
    if (!restoring) {
      reflect(value);
      commit(value);
    }
  });
  return (value) => {
    restoring = true;
    try {
      toggle.setValue(value);
      reflect(value);
    } finally {
      restoring = false;
    }
  };
}

export function nativeSettingLabel(element: HTMLElement): HTMLLabelElement | null {
  const label = element.closest("label");
  return label === element ? label : null;
}

export function createSettingsRow(
  container: HTMLElement,
  options: SettingsRowOptions,
): SettingsRow {
  const row = container.createDiv({ cls: "setting-item" });
  if (options.className !== undefined) {
    row.classList.add(options.className);
  }
  const info = row.createDiv({ cls: "setting-item-info" });
  info.createDiv({ cls: "setting-item-name", text: options.name });
  if (options.description !== undefined) {
    info.createDiv({ cls: "setting-item-description", text: options.description });
  }
  const control = row.createDiv({ cls: "setting-item-control" });
  return { control, info, row };
}

export function createSettingsHeading(
  container: HTMLElement,
  name: string,
  description: string,
): { readonly headingId: string; readonly descriptionId: string } {
  const info = container.createDiv({ cls: "inkbook-settings-visual-info" });
  const prefix = `inkbook-settings-heading-${++nextVisualHeading}`;
  const heading = info.createDiv({ cls: "setting-item-name", text: name });
  heading.id = prefix;
  const detail = info.createDiv({ cls: "setting-item-description", text: description });
  detail.id = `${prefix}-description`;
  return { headingId: heading.id, descriptionId: detail.id };
}

export function createSettingsVisualControlRow(
  setting: Setting,
  name: string,
  description: string,
) {
  setting.settingEl.replaceChildren();
  setting.settingEl.classList.add("inkbook-settings-visual-row");
  const copy = createSettingsHeading(setting.settingEl, name, description);
  const content = setting.settingEl.createDiv({ cls: "inkbook-settings-inline-controls" });
  return { content, copy };
}

export function bindSettingsAction(
  element: HTMLElement,
  activate: () => void,
  tone?: InkbookSettingActionTone,
): () => void {
  element.classList.add("mod-action", "tappable");
  element.dataset.inkbookSettingActionTone = tone ?? "neutral";
  element.tabIndex = 0;
  element.setAttribute("role", "button");
  const icon = element.createSpan({
    cls: "inkbook-settings-action-icon",
    attr: { "aria-hidden": "true" },
  });
  setIcon(icon, tone === undefined ? "chevron-right" : "rotate-ccw");
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    activate();
  };
  element.addEventListener("click", activate);
  element.addEventListener("keydown", onKeyDown);
  return () => {
    icon.remove();
    element.removeEventListener("click", activate);
    element.removeEventListener("keydown", onKeyDown);
  };
}

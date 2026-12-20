import {
  type MenuLocalizationOptions,
  menuTranslator,
  updateMenuText,
} from "./localized-menu-text";
import { OPACITY_ICON_ID, PRESSURE_SENSITIVITY_ICON_ID } from "../../rendering/ui/icon-ids";
import { choiceSummary, controlLabel } from "./localized-style-labels";
import type { StyleControl } from "./editor-menu-types";
import { menuDomWindow } from "./menu-dom";

export interface StyleControlFieldOptions extends MenuLocalizationOptions {
  readonly ownerDocument: Document;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly settingsCopy?: {
    readonly descriptions: Readonly<Record<string, string>>;
    readonly headingId?: string | undefined;
  };
}

let nextControlLabel = 0;

const CONTROL_ICONS: Readonly<Record<string, string>> = {
  "text-font-family": "type",
  "text-font-size": "a-large-small",
  "text-bold": "bold",
  "text-italic": "italic",
  "text-underline": "underline",
  "text-strikethrough": "strikethrough",
  "text-alignment": "align-left",
  "text-background-color": "paint-bucket",
  "text-background-opacity": OPACITY_ICON_ID,
  color: "palette",
  "stroke-width": "minus",
  opacity: OPACITY_ICON_ID,
  "pressure-enabled": PRESSURE_SENSITIVITY_ICON_ID,
  "hold-to-shape-enabled": "shapes",
  "snapping-enabled": "magnet",
  "eraser-radius": "eraser",
  "outline-color": "palette",
  "outline-width": "minus",
  "outline-style": "ellipsis",
  "outline-opacity": OPACITY_ICON_ID,
  "fill-color": "paint-bucket",
  "fill-opacity": OPACITY_ICON_ID,
  "arrow-start-node": "move-left",
  "arrow-end-node": "move-right",
  "coordinate-dimension": "box",
  "table-columns": "columns-3",
  "active-buffer-lines": "rows-3",
};

export function addHeadingIcon(
  header: HTMLElement,
  options: StyleControlFieldOptions,
  controlId: string,
): void {
  if (options.settingsCopy !== undefined) {
    return;
  }
  const icon = header.createSpan({ cls: "inkbook-menu-control-icon" });
  icon.setAttribute("aria-hidden", "true");
  options.renderIcon(icon, CONTROL_ICONS[controlId] ?? "settings-2");
}

export function createField(
  options: StyleControlFieldOptions,
  control: StyleControl,
): { readonly field: HTMLElement; readonly body: HTMLElement } {
  const field = menuDomWindow(options.ownerDocument, "style menu").createEl("section", {
    cls: "inkbook-menu-control",
  });
  field.dataset.control = control.id;
  field.setAttribute("role", "group");
  const externalHeading = options.settingsCopy?.headingId;
  if (externalHeading === undefined) {
    createFieldHeader(field, options, control);
  } else {
    field.setAttribute("aria-labelledby", externalHeading);
  }
  const description = options.settingsCopy?.descriptions[control.id];
  if (description !== undefined) {
    field.createEl("p", { cls: "inkbook-menu-control-description", text: description });
  }
  const body = field.createDiv({ cls: "inkbook-menu-control-body" });
  return { field, body };
}

export function isVisualOnlyChoice(controlId: string): boolean {
  return (
    controlId.endsWith("color") ||
    controlId === "text-alignment" ||
    controlId === "outline-style" ||
    controlId.startsWith("arrow-") ||
    controlId === "coordinate-dimension" ||
    controlId === "selection-area"
  );
}

function createFieldHeader(
  field: HTMLElement,
  options: StyleControlFieldOptions,
  control: StyleControl,
): void {
  const header = field.createDiv({ cls: "inkbook-menu-control-header" });
  addHeadingIcon(header, options, control.id);
  const label = header.createSpan({ cls: "inkbook-menu-control-label" });
  label.id = `inkbook-style-label-${++nextControlLabel}`;
  field.setAttribute("aria-labelledby", label.id);
  updateMenuText(options, () => {
    label.textContent =
      "mixed" in control && control.mixed
        ? menuTranslator(options)("editor.style.mixed-label", {
            label: controlLabel(options, control),
          })
        : controlLabel(options, control);
    if (control.kind === "choice" && isVisualOnlyChoice(control.id)) {
      label.textContent = controlLabel(options, control);
      const valueLabel =
        header.querySelector<HTMLElement>(".inkbook-menu-control-value-label") ??
        header.createSpan({ cls: "inkbook-menu-control-value-label" });
      valueLabel.id = `${label.id}-value`;
      valueLabel.textContent = choiceSummary(options, control);
      field.setAttribute("aria-labelledby", `${label.id} ${valueLabel.id}`);
    }
  });
}

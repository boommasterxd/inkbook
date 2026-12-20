import type { StyleChoiceOption, StyleControl } from "./editor-menu-types";
import { BUILT_IN_COLOR_OPTIONS } from "../../domain/settings/color-palette";
import type { MenuLocalizationOptions as StyleMenuContentOptions } from "./localized-menu-text";
import { editor } from "../../domain/localization/locales/en/editor";
import { menuTranslator } from "./localized-menu-text";

export function choiceSummary(
  options: StyleMenuContentOptions,
  control: Extract<StyleControl, { kind: "choice" }>,
  selected?: StyleChoiceOption,
): string {
  const option = selected ?? control.options.find(({ value }) => value === control.value);
  if (option === undefined || (selected === undefined && control.mixed === true)) {
    return menuTranslator(options)("editor.style.mixed");
  }
  return option.value === "theme-text"
    ? menuTranslator(options)("editor.style.auto")
    : choiceLabel(options, control.id, option);
}

export function controlLabel(options: StyleMenuContentOptions, control: StyleControl): string {
  const key = `editor.control.${control.id}`;
  return (options.localization === undefined && options.t === undefined) || !isEditorMessage(key)
    ? control.label
    : menuTranslator(options)(key);
}

export function choiceLabel(
  options: StyleMenuContentOptions,
  id: string,
  option: StyleChoiceOption,
): string {
  if (options.localization === undefined && options.t === undefined) {
    return option.label;
  }
  if (id.endsWith("width") || id === "text-font-family") {
    return option.label;
  }
  const key =
    id === "selection-area" ? `editor.shape.${option.value}` : `editor.option.${option.value}`;
  if (id.endsWith("color") && option.value.startsWith("#")) {
    const builtIn = BUILT_IN_COLOR_OPTIONS.find(
      ({ color }) => color.type === "rgba" && color.value === option.value,
    );
    return builtIn === undefined
      ? option.label
      : menuTranslator(options)(`editor.option.${builtIn.key}`);
  }
  return isEditorMessage(key) ? menuTranslator(options)(key) : option.label;
}

function isEditorMessage(key: string): key is keyof typeof editor {
  return Object.prototype.hasOwnProperty.call(editor, key);
}

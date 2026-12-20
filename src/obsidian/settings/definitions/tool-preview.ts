import type { StartupToolV1, ToolDefaultsV1 } from "../../../domain/settings";
import { PEN_WIDTH_STYLE_OPTIONS } from "../../menus/tool-style-controls";
import type { SettingsDisclosure } from "../settings-disclosure";
import type { StyleChoiceOption } from "../../menus/editor-menu-types";
import type { Translator } from "../../../domain/localization";
import { choiceLabel } from "../../menus/localized-style-labels";
import { serializeStyleColor } from "../../menus/style-color-options";
import { setIcon } from "obsidian";
import { toolIconId } from "../../../rendering/ui/icon-ids";
import { widthPreviewPixels } from "../../menus/style-choice-preview";

/** Show saved defaults without preparing a control panel or loading a font. */
export function createToolPreview(
  { title, trigger }: SettingsDisclosure,
  tool: StartupToolV1,
  t: Translator,
  fonts?: () => readonly StyleChoiceOption[],
) {
  const icon = trigger.createSpan({
    cls: "inkbook-settings-tool-icon",
    attr: { "aria-hidden": "true" },
  });
  title.before(icon);
  const sample = trigger.createSpan({ cls: "inkbook-settings-tool-sample" });
  sample.id = `${title.id}-sample`;
  title.after(" ", sample);
  let currentIcon: string | undefined;
  return (defaults: ToolDefaultsV1): void => {
    const id = toolIconId(tool, defaults);
    if (currentIcon !== id) {
      setIcon(icon, id);
      currentIcon = id;
    }
    if (tool === "draw" || tool === "highlighter" || tool === "straight-highlighter") {
      renderStroke(sample, tool, defaults, t);
    } else if (tool === "select") {
      sample.textContent = t(`editor.shape.${defaults.select.area}`);
    } else if (tool === "text") {
      const family = fonts?.().find(({ value }) => value === defaults.text.fontFamily)?.label;
      sample.textContent = [family, defaults.text.fontSize].filter(Boolean).join(" · ");
    } else if (tool === "eraser") {
      sample.textContent = `${defaults.eraser.radius} px`;
    } else if (tool === "coordinate-system") {
      sample.textContent = t(`editor.option.${defaults.coordinateSystem.dimension}`);
    }
    if (sample.hasChildNodes()) {
      trigger.setAttribute("aria-labelledby", `${title.id} ${sample.id}`);
    }
  };
}

const STROKES = {
  draw: {
    key: "pen",
    path: "M5 16 C16 9 23 2 26 6 S17 20 24 17 S34 7 37 10 S35 18 42 14 Q48 10 54 11",
  },
  highlighter: { key: "highlighter", path: "M5 15 Q26 6 54 11" },
  "straight-highlighter": { key: "straightHighlighter", path: "M5 12 H54" },
} as const;

function renderStroke(
  parent: HTMLElement,
  tool: keyof typeof STROKES,
  defaults: ToolDefaultsV1,
  t: Translator,
): void {
  const { color, opacity, width } = defaults[STROKES[tool].key];
  const name = choiceLabel({ t }, "color", { value: serializeStyleColor(color), label: "" });
  const size = PEN_WIDTH_STYLE_OPTIONS.find((option) => option.value === String(width))?.label;
  const detail =
    parent.querySelector("span") ?? parent.createSpan({ cls: "inkbook-menu-visually-hidden" });
  detail.textContent = [name, size, `${Math.round(opacity * 100)} %`].join(", ");
  const svg = parent.querySelector("svg") ?? parent.createSvg("svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 60 24");
  svg.setAttribute("focusable", "false");
  const path = svg.querySelector("path") ?? svg.createSvg("path");
  path.setAttribute("d", STROKES[tool].path);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-width", String(widthPreviewPixels(String(width))));
  path.setAttribute("stroke", color.type === "theme-text" ? "currentColor" : color.value);
  path.setAttribute("stroke-opacity", String(opacity));
}

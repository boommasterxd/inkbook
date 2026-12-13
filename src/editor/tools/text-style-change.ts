import { type StyleChange, isTextStyleChange } from "./style-change-validation";
import type { TextElementV2, TextStyleV2 } from "../../domain/schema/public";
import type { TextDefaultsV2 } from "../../domain/settings/types";
import { changeWholeTextMark } from "./text-mark-style";
import { equalTextValue } from "./text-style-summary";

type TextEdit = {
  [Key in keyof TextDefaultsV2]: {
    readonly key: Key;
    readonly value: TextDefaultsV2[Key];
  };
}[keyof TextDefaultsV2];

function textEdit(change: StyleChange): TextEdit | undefined {
  if (change.property === "color") {
    return { key: "color", value: change.value };
  }
  if (change.property === "opacity") {
    return { key: "opacity", value: change.value };
  }
  if (change.property === "fill-color") {
    return { key: "backgroundColor", value: change.value };
  }
  if (change.property === "fill-opacity") {
    return { key: "backgroundOpacity", value: change.value };
  }
  if (!isTextStyleChange(change)) {
    return undefined;
  }
  switch (change.property) {
    case "text-font-family":
      return { key: "fontFamily", value: change.value };
    case "text-font-size":
      return { key: "fontSize", value: change.value };
    case "text-alignment":
      return { key: "alignment", value: change.value };
    case "text-background-color":
      return { key: "backgroundColor", value: change.value };
    case "text-background-opacity":
      return { key: "backgroundOpacity", value: change.value };
    case "text-bold":
      return { key: "bold", value: change.value };
    case "text-italic":
      return { key: "italic", value: change.value };
    case "text-underline":
      return { key: "underline", value: change.value };
    case "text-strikethrough":
      return { key: "strikethrough", value: change.value };
    default:
      return undefined;
  }
}

export function changeTextElement(element: TextElementV2, change: StyleChange): TextElementV2 {
  const edit = textEdit(change);
  if (edit === undefined) {
    throw new RangeError(`Style property ${change.property} does not apply to text.`);
  }
  const { key, value } = edit;
  if (key === "alignment") {
    return changeTextAlignment(element, value);
  }
  if (key === "backgroundColor" || key === "backgroundOpacity") {
    return changeTextBackground(element, key, structuredClone(value));
  }
  if (key === "bold" || key === "italic" || key === "strikethrough") {
    return changeWholeTextMark(element, key, value);
  }
  return changeTextPaint(element, key, value);
}

function changeTextAlignment(
  element: TextElementV2,
  alignment: TextDefaultsV2["alignment"],
): TextElementV2 {
  const paragraphs =
    element.paragraphs.length === 0 ? [{ start: 0, alignment: "left" }] : element.paragraphs;
  if (paragraphs.every((paragraph) => paragraph.alignment === alignment)) {
    return element;
  }
  return { ...element, paragraphs: paragraphs.map(({ start }) => ({ start, alignment })) };
}

function changeTextPaint<Key extends keyof TextStyleV2>(
  element: TextElementV2,
  key: Key,
  value: TextStyleV2[Key],
): TextElementV2 {
  if (
    equalTextValue(element.style[key], value) &&
    element.ranges.every(
      (range) => range.style[key] === undefined || equalTextValue(range.style[key], value),
    )
  ) {
    return element;
  }
  const ranges = element.ranges.flatMap((range) => {
    const style = { ...range.style };
    delete style[key];
    return Object.keys(style).length === 0 ? [] : [{ ...range, style }];
  });
  return { ...element, style: { ...element.style, [key]: structuredClone(value) }, ranges };
}

function changeTextBackground<Key extends "backgroundColor" | "backgroundOpacity">(
  element: TextElementV2,
  key: Key,
  value: TextElementV2[Key],
): TextElementV2 {
  let changed = !equalTextValue(element[key], value);
  const ranges = element.ranges.flatMap((range) => {
    if (range.style[key] === undefined) {
      return [range];
    }
    changed = true;
    const style = { ...range.style };
    delete style[key];
    return Object.keys(style).length ? [{ ...range, style }] : [];
  });
  const lines = element.layout.lines.map((line) => {
    let lineChanged = false;
    const runs = line.runs.map((run) => {
      if (run.style?.[key] === undefined) {
        return run;
      }
      changed = lineChanged = true;
      const { style: previous, ...fields } = run;
      const style = { ...previous };
      delete style[key];
      return Object.keys(style).length ? { ...fields, style } : fields;
    });
    return lineChanged ? { ...line, runs } : line;
  });
  return changed
    ? { ...element, [key]: value, ranges, layout: { ...element.layout, lines } }
    : element;
}

export function changeTextDefaults(values: TextDefaultsV2, change: StyleChange): void {
  const edit = textEdit(change);
  if (edit !== undefined) {
    Object.assign(values, { [edit.key]: structuredClone(edit.value) });
  }
}

export function textDefaultsMatch(values: TextDefaultsV2, change: StyleChange): boolean {
  const edit = textEdit(change);
  return edit === undefined || equalTextValue(values[edit.key], edit.value);
}

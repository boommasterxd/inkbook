import type {
  BoxShapeElementV1,
  InkElementV1,
  ShapeStyleV1,
  StrokeStyleV1,
} from "../../domain/schema/public";
import {
  type StyleChange,
  type TextStyleChange,
  canonicalStyleChange,
  isTextStyleChange,
  validateChange,
} from "./style-change-validation";
import { changeCoordinateSystemDimension, changeTableColumns } from "../../domain/geometry/public";
import { equalStyleColor, isClosedShapeKind, shapeStylePatch } from "./shape-style-change";
import { changeTextElement } from "./text-style-change";

import { validateInternalStyleReplacement } from "../../domain/elements/runtime-replacement-validation";
export type { StyleChange } from "./style-change-validation";
export { applyToolStyleChange } from "./tool-style-change";

export interface SelectionStyleChangeResult {
  readonly elements: readonly InkElementV1[];
  readonly changed: boolean;
}

type DrawableElement = Exclude<InkElementV1, { kind: "image" | "text" }>;
type DrawableStyleChange = Exclude<StyleChange, TextStyleChange | ToolOnlyChange>;

export function applySelectionStyleChange(
  elements: readonly InkElementV1[],
  change: StyleChange,
): SelectionStyleChangeResult {
  const canonicalChange = canonicalStyleChange(change);
  const styled = elements.filter((element) => element.kind !== "image");
  if (styled.length === 0 && elements.length > 0) {
    return { elements, changed: false };
  }
  assertSelectionCompatibility(styled, canonicalChange);
  const changedElements = elements.map((element) =>
    element.kind === "image"
      ? element
      : changeElement(element, elementStyleChange(element, canonicalChange)),
  );
  const changed = changedElements.some((element, index) => element !== elements[index]);
  return { elements: changed ? changedElements : elements, changed };
}

function elementStyleChange(element: InkElementV1, change: StyleChange): StyleChange {
  if (isStrokeStyled(element) || element.kind === "text") {
    return change;
  }
  if (change.property === "color") {
    return { property: "outline-color", value: change.value };
  }
  if (change.property === "stroke-width") {
    return { property: "outline-width", value: change.value };
  }
  return change.property === "opacity"
    ? { property: "outline-opacity", value: change.value }
    : change;
}

function changeElement(element: InkElementV1, change: StyleChange): InkElementV1 {
  validateChange(change);
  if (element.kind === "image") {
    return element;
  }
  if (isToolOnlyChange(change)) {
    throw new RangeError(`${change.property} does not apply to an existing selection.`);
  }
  if (element.kind === "text") {
    const changed = changeTextElement(element, change);
    return changed === element ? element : validateStyleReplacement(element, changed);
  }
  if (isTextStyleChange(change)) {
    throw new RangeError(`Unsupported style property ${change.property}.`);
  }
  if (elementValueMatches(element, change)) {
    return element;
  }
  return validateStyleReplacement(element, changeDrawableStyle(element, change));
}

function changeDrawableStyle(element: DrawableElement, change: DrawableStyleChange): InkElementV1 {
  switch (change.property) {
    case "color":
      return withStyle(element, { color: structuredClone(change.value) });
    case "stroke-width":
      return withStyle(element, { width: change.value });
    case "opacity":
      return withStyle(element, { opacity: change.value });
    case "outline-color":
    case "outline-width":
    case "outline-style":
    case "outline-opacity":
    case "fill-color":
    case "fill-opacity":
      return withStyle(element, shapeStylePatch(change));
    case "arrow-start-node":
    case "arrow-end-node": {
      if (element.kind !== "arrow") {
        throw new RangeError("Arrow nodes require an arrow.");
      }
      return change.property === "arrow-start-node"
        ? { ...element, startNode: change.value }
        : { ...element, endNode: change.value };
    }
    case "coordinate-dimension":
      if (element.kind !== "coordinate-system") {
        throw new RangeError("Coordinate dimensions require a coordinate system.");
      }
      return changeCoordinateSystemDimension(element, change.value);
    case "table-columns":
      if (element.kind !== "table") {
        throw new RangeError("Table columns require a table.");
      }
      return changeTableColumns(element, change.value);
    default:
      throw new RangeError("Unsupported drawing style property.");
  }
}

function validateStyleReplacement(element: InkElementV1, result: InkElementV1): InkElementV1 {
  const validation = validateInternalStyleReplacement(element, result);
  if (!validation.ok) {
    throw new RangeError(`${validation.error.path}: ${validation.error.message}`);
  }
  return validation.value;
}

function assertSelectionCompatibility(
  elements: readonly InkElementV1[],
  change: StyleChange,
): void {
  if (elements.length === 0) {
    throw new RangeError("A style change requires a non-empty selection.");
  }
  if (isToolOnlyChange(change)) {
    throw new RangeError(`Style property ${change.property} is not shared by the selection.`);
  }
  const compatible = elements.every((element) => {
    if (isTextStyleChange(change)) {
      return element.kind === "text";
    }
    switch (change.property) {
      case "color":
      case "opacity":
        return true;
      case "stroke-width":
        return element.kind !== "text";
      case "outline-color":
      case "outline-width":
      case "outline-style":
      case "outline-opacity":
        return !isStrokeStyled(element) && element.kind !== "text";
      case "fill-color":
      case "fill-opacity":
        return isClosedShapeKind(element.kind) || element.kind === "text";
      case "arrow-start-node":
      case "arrow-end-node":
        return element.kind === "arrow";
      case "coordinate-dimension":
        return element.kind === "coordinate-system";
      case "table-columns":
        return element.kind === "table";
      default:
        return false;
    }
  });
  if (!compatible) {
    throw new RangeError(`Style property ${change.property} is not shared by the selection.`);
  }
}

function withStyle(
  element: DrawableElement,
  patch: Partial<StrokeStyleV1 & ShapeStyleV1>,
): InkElementV1 {
  if (isStrokeStyled(element)) {
    return { ...element, style: { ...element.style, ...patch } };
  }
  if (isClosedShape(element)) {
    return { ...element, style: { ...element.style, ...patch } };
  }
  return { ...element, style: { ...element.style, ...patch } };
}

function elementValueMatches(element: DrawableElement, change: DrawableStyleChange): boolean {
  const style: Partial<StrokeStyleV1 & ShapeStyleV1> = element.style;
  switch (change.property) {
    case "color":
      return equalStyleColor(style.color, change.value);
    case "stroke-width":
      return style.width === change.value;
    case "opacity":
      return style.opacity === change.value;
    case "outline-color":
      return equalStyleColor(style.outlineColor, change.value);
    case "outline-width":
      return style.outlineWidth === change.value;
    case "outline-style":
      return style.outlineStyle === change.value;
    case "outline-opacity":
      return style.outlineOpacity === change.value;
    case "fill-color":
      return equalStyleColor(style.fillColor, change.value);
    case "fill-opacity":
      return style.fillOpacity === change.value;
    case "arrow-start-node":
      return element.kind === "arrow" && element.startNode === change.value;
    case "arrow-end-node":
      return element.kind === "arrow" && element.endNode === change.value;
    case "coordinate-dimension":
      return element.kind === "coordinate-system" && element.dimension === change.value;
    case "table-columns":
      return element.kind === "table" && element.columns === change.value;
    default:
      return false;
  }
}

type ToolOnlyChange = Extract<
  StyleChange,
  {
    readonly property:
      | "pressure-enabled"
      | "hold-to-shape-enabled"
      | "snapping-enabled"
      | "eraser-radius"
      | "selection-area"
      | "selection-inclusion";
  }
>;

function isToolOnlyChange(change: StyleChange): change is ToolOnlyChange {
  return (
    change.property === "pressure-enabled" ||
    change.property === "hold-to-shape-enabled" ||
    change.property === "snapping-enabled" ||
    change.property === "eraser-radius" ||
    change.property === "selection-area" ||
    change.property === "selection-inclusion"
  );
}

function isStrokeStyled(
  element: InkElementV1,
): element is Extract<InkElementV1, { kind: "stroke" | "straight-highlighter" }> {
  return element.kind === "stroke" || element.kind === "straight-highlighter";
}

function isClosedShape(element: InkElementV1): element is BoxShapeElementV1 {
  return isClosedShapeKind(element.kind);
}

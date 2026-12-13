import type {
  BoxShapeElementV1,
  ColorV1,
  OutlineStyleV1,
  ShapeStyleV1,
} from "../../domain/schema/public";
import type { StyleChange } from "./style-change-validation";

export function shapeStylePatch(change: StyleChange): Partial<ShapeStyleV1> {
  if (change.property === "outline-color") {
    return { outlineColor: structuredClone(change.value) };
  }
  if (change.property === "outline-width") {
    return { outlineWidth: change.value };
  }
  if (change.property === "outline-style") {
    return { outlineStyle: change.value };
  }
  if (change.property === "outline-opacity") {
    return { outlineOpacity: change.value };
  }
  if (change.property === "fill-color") {
    return { fillColor: structuredClone(change.value) };
  }
  return change.property === "fill-opacity" ? { fillOpacity: change.value } : {};
}

export function shapeValueMatches(
  style: OutlineStyleV1 | ShapeStyleV1,
  change: StyleChange,
): boolean {
  if (change.property === "outline-color") {
    return equalStyleColor(style.outlineColor, change.value);
  }
  if (change.property === "outline-width") {
    return style.outlineWidth === change.value;
  }
  if (change.property === "outline-style") {
    return style.outlineStyle === change.value;
  }
  if (change.property === "outline-opacity") {
    return style.outlineOpacity === change.value;
  }
  if (change.property === "fill-color") {
    return "fillColor" in style && equalStyleColor(style.fillColor, change.value);
  }
  return (
    change.property === "fill-opacity" &&
    "fillOpacity" in style &&
    style.fillOpacity === change.value
  );
}

export function equalStyleColor(left: ColorV1 | null | undefined, right: ColorV1 | null): boolean {
  if (left === null || left === undefined || right === null) {
    return left === right;
  }
  return (
    left.type === right.type &&
    (left.type === "theme-text" || (right.type === "rgba" && left.value === right.value))
  );
}

export function isClosedShapeKind(kind: string): kind is BoxShapeElementV1["kind"] {
  return (
    kind === "rectangle" ||
    kind === "ellipse" ||
    kind === "triangle" ||
    kind === "octagon" ||
    kind === "star" ||
    kind === "parallelogram" ||
    kind === "diamond"
  );
}

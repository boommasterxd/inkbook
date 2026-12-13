import type { StartupToolV1, ToolDefaultsV1 } from "../../domain/settings/types";
import {
  type StyleChange,
  canonicalStyleChange,
  isTextStyleChange,
} from "./style-change-validation";
import { changeTextDefaults, textDefaultsMatch } from "./text-style-change";
import {
  equalStyleColor,
  isClosedShapeKind,
  shapeStylePatch,
  shapeValueMatches,
} from "./shape-style-change";

interface ToolStyleChangeResult {
  readonly toolValues: ToolDefaultsV1;
  readonly changed: boolean;
}

export function applyToolStyleChange(
  toolValues: ToolDefaultsV1,
  tool: StartupToolV1,
  change: StyleChange,
): ToolStyleChangeResult {
  const canonicalChange = canonicalStyleChange(change);
  assertToolCompatibility(tool, canonicalChange);
  if (toolValueMatches(toolValues, tool, canonicalChange)) {
    return { toolValues, changed: false };
  }
  const next = structuredClone(toolValues);
  changeToolValues(next, tool, canonicalChange);
  return { toolValues: next, changed: true };
}

function assertToolCompatibility(tool: StartupToolV1, change: StyleChange): void {
  if (change.property === "pressure-enabled" || change.property === "hold-to-shape-enabled") {
    if (tool !== "draw") {
      throw new RangeError(`Style property ${change.property} does not apply to ${tool}.`);
    }
    return;
  }
  if (change.property === "snapping-enabled") {
    if (tool !== "line" && tool !== "arrow") {
      throw new RangeError(`Style property ${change.property} does not apply to ${tool}.`);
    }
    return;
  }
  if (isTextStyleChange(change)) {
    if (tool !== "text") {
      throw new RangeError(`Text style does not apply to ${tool}.`);
    }
    return;
  }
  const compatible = (() => {
    switch (change.property) {
      case "color":
      case "opacity":
      case "stroke-width":
        return supportsStrokePaint(tool, change.property);
      case "outline-color":
      case "outline-width":
      case "outline-style":
      case "outline-opacity":
        return !isNonShapeTool(tool);
      case "fill-color":
      case "fill-opacity":
        return isClosedShapeKind(tool);
      case "arrow-start-node":
      case "arrow-end-node":
        return tool === "arrow";
      case "coordinate-dimension":
        return tool === "coordinate-system";
      case "table-columns":
        return tool === "table";
      case "eraser-radius":
        return tool === "eraser";
      case "selection-area":
      case "selection-inclusion":
        return tool === "select";
      default:
        return false;
    }
  })();
  if (!compatible) {
    throw new RangeError(`Style property ${change.property} does not apply to ${tool}.`);
  }
}

function changeToolValues(values: ToolDefaultsV1, tool: StartupToolV1, change: StyleChange): void {
  if (tool === "text") {
    changeTextDefaults(values.text, change);
    return;
  }
  if (change.property === "hold-to-shape-enabled") {
    values.pen.holdToShapeEnabled = change.value;
    return;
  }
  if (change.property === "snapping-enabled") {
    snappingDefaults(values, tool).snappingEnabled = change.value;
    return;
  }
  if (change.property === "selection-area") {
    values.select.area = change.value;
    return;
  }
  if (change.property === "selection-inclusion") {
    values.select.inclusion = change.value;
    return;
  }
  if (change.property === "eraser-radius") {
    values.eraser.radius = change.value;
    return;
  }
  if (change.property === "coordinate-dimension") {
    values.coordinateSystem.dimension = change.value;
    return;
  }
  if (change.property === "table-columns") {
    values.table.columns = change.value;
    return;
  }
  if (change.property === "arrow-start-node" || change.property === "arrow-end-node") {
    const key = change.property === "arrow-start-node" ? "startNode" : "endNode";
    values.arrow[key] = change.value;
    return;
  }
  const target = strokeToolDefaults(values, tool);
  if (target !== null) {
    if (change.property === "color") {
      target.color = structuredClone(change.value);
    } else if (change.property === "stroke-width") {
      target.width = change.value;
    } else if (change.property === "opacity") {
      target.opacity = change.value;
    } else if (change.property === "pressure-enabled" && "pressureEnabled" in target) {
      target.pressureEnabled = change.value;
    }
    return;
  }
  if (!isShapeTool(tool)) {
    throw new RangeError(`Tool ${tool} has no shape style.`);
  }
  const style = values.shapes[tool];
  Object.assign(style, shapeStylePatch(change));
}

function toolValueMatches(
  values: ToolDefaultsV1,
  tool: StartupToolV1,
  change: StyleChange,
): boolean {
  if (tool === "text") {
    return textDefaultsMatch(values.text, change);
  }
  if (change.property === "hold-to-shape-enabled") {
    return values.pen.holdToShapeEnabled === change.value;
  }
  if (change.property === "snapping-enabled") {
    return snappingDefaults(values, tool).snappingEnabled === change.value;
  }
  if (change.property === "selection-area") {
    return values.select.area === change.value;
  }
  if (change.property === "selection-inclusion") {
    return values.select.inclusion === change.value;
  }
  if (change.property === "eraser-radius") {
    return values.eraser.radius === change.value;
  }
  if (change.property === "coordinate-dimension") {
    return values.coordinateSystem.dimension === change.value;
  }
  if (change.property === "table-columns") {
    return values.table.columns === change.value;
  }
  if (change.property === "arrow-start-node") {
    return values.arrow.startNode === change.value;
  }
  if (change.property === "arrow-end-node") {
    return values.arrow.endNode === change.value;
  }
  const stroke = strokeToolDefaults(values, tool);
  if (stroke !== null) {
    return strokeValueMatches(stroke, change);
  }
  if (!isShapeTool(tool)) {
    throw new RangeError(`Tool ${tool} has no shape style.`);
  }
  return shapeValueMatches(values.shapes[tool], change);
}

function strokeValueMatches(
  values: ToolDefaultsV1["pen"] | ToolDefaultsV1["highlighter"],
  change: StyleChange,
): boolean {
  if (change.property === "color") {
    return equalStyleColor(values.color, change.value);
  }
  if (change.property === "stroke-width") {
    return values.width === change.value;
  }
  if (change.property === "opacity") {
    return values.opacity === change.value;
  }
  return (
    change.property === "pressure-enabled" &&
    "pressureEnabled" in values &&
    values.pressureEnabled === change.value
  );
}

function strokeToolDefaults(
  values: ToolDefaultsV1,
  tool: StartupToolV1,
): ToolDefaultsV1["pen"] | ToolDefaultsV1["highlighter"] | null {
  if (tool === "draw") {
    return values.pen;
  }
  if (tool === "highlighter") {
    return values.highlighter;
  }
  if (tool === "straight-highlighter") {
    return values.straightHighlighter;
  }
  return null;
}

function isShapeTool(tool: StartupToolV1): tool is keyof ToolDefaultsV1["shapes"] {
  return !isNonShapeTool(tool);
}

function isNonShapeTool(tool: StartupToolV1): boolean {
  return (
    tool === "select" ||
    tool === "eraser" ||
    tool === "text" ||
    tool === "draw" ||
    tool === "highlighter" ||
    tool === "straight-highlighter"
  );
}

function supportsStrokePaint(tool: StartupToolV1, property: string): boolean {
  return (
    tool === "draw" ||
    tool === "highlighter" ||
    tool === "straight-highlighter" ||
    (tool === "text" && property !== "stroke-width")
  );
}

function snappingDefaults(
  values: ToolDefaultsV1,
  tool: StartupToolV1,
): ToolDefaultsV1["line"] | ToolDefaultsV1["arrow"] {
  if (tool !== "line" && tool !== "arrow") {
    throw new RangeError(`Tool ${tool} has no snapping preference.`);
  }
  return values[tool];
}

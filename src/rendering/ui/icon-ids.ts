import type { SelectionAreaV1, StartupToolV1, ToolDefaultsV1 } from "../../domain/settings/types";
import type { ArrowNodeV1 } from "../../domain/schema/public";
import type { ShapeId } from "./toolbar-types";

export const STRAIGHT_HIGHLIGHTER_ICON_ID = "inkbook-straight-highlighter";
export const DRAWING_TOOL_ICON_IDS = {
  draw: "pen",
  highlighter: "highlighter",
  "straight-highlighter": STRAIGHT_HIGHLIGHTER_ICON_ID,
} as const;
export const CAUTION_ERASER_ICON_ID = "inkbook-eraser-caution";
export const OPACITY_ICON_ID = "inkbook-opacity";
export const PRESSURE_SENSITIVITY_ICON_ID = "inkbook-pressure-sensitivity";
export const BACKGROUND_SQUARES_ICON_ID = "inkbook-background-squares";

export const SELECTION_AREA_ICON_IDS: Readonly<Record<SelectionAreaV1, string>> = {
  rectangle: "square-mouse-pointer",
  lasso: "lasso-select",
};

export const SHAPE_ICON_IDS: Readonly<Record<ShapeId, string>> = {
  line: "inkbook-shape-line",
  arrow: "inkbook-shape-arrow",
  rectangle: "inkbook-shape-rectangle",
  ellipse: "inkbook-shape-ellipse",
  triangle: "inkbook-shape-triangle",
  star: "inkbook-shape-star",
  octagon: "inkbook-shape-octagon",
  parallelogram: "inkbook-shape-parallelogram",
  diamond: "inkbook-shape-diamond",
  "coordinate-system": "inkbook-shape-coordinate-system",
  table: "inkbook-shape-table",
};

export interface ActiveShapeIconState {
  readonly arrowStart: ArrowNodeV1;
  readonly arrowEnd: ArrowNodeV1;
  readonly coordinateDimension: "2d" | "3d";
}

export function arrowShapeIconId(start: ArrowNodeV1, end: ArrowNodeV1): string {
  return `inkbook-shape-arrow-${start}-${end}`;
}

export function arrowNodeIconId(node: ArrowNodeV1, side: "start" | "end"): string {
  return `inkbook-arrow-node-${side}-${node}`;
}

export function coordinateSystemIconId(dimension: "2d" | "3d"): string {
  return `inkbook-shape-coordinate-system-${dimension}`;
}

export function selectionAreaIconId(area: SelectionAreaV1): string {
  return SELECTION_AREA_ICON_IDS[area];
}

export function activeShapeIconId(shape: ShapeId, state: ActiveShapeIconState): string {
  if (shape === "arrow") {
    return arrowShapeIconId(state.arrowStart, state.arrowEnd);
  }
  if (shape === "coordinate-system") {
    return coordinateSystemIconId(state.coordinateDimension);
  }
  return SHAPE_ICON_IDS[shape];
}

export function toolIconId(tool: StartupToolV1, defaults: ToolDefaultsV1): string {
  if (tool === "eraser") {
    return "eraser";
  }
  if (tool === "text") {
    return "type";
  }
  if (tool === "select") {
    return selectionAreaIconId(defaults.select.area);
  }
  if (tool === "draw" || tool === "highlighter" || tool === "straight-highlighter") {
    return DRAWING_TOOL_ICON_IDS[tool];
  }
  return activeShapeIconId(tool, {
    arrowStart: defaults.arrow.startNode,
    arrowEnd: defaults.arrow.endNode,
    coordinateDimension: defaults.coordinateSystem.dimension,
  });
}

import {
  type Bounds,
  quadraticPoint,
  rotatePointClockwise,
  tableColumnOffsets,
  tableWidth,
  unionBounds,
} from "../../domain/geometry/public";
import type { BoxAnchorV1, InkElementV1, PointV1 } from "../../domain/schema/public";
import { type OrientedSelectionFrame, selectionFramePoint } from "./selection-frame";
import type { SelectedElementGeometry } from "./handle-types";
import { selectionCenterlineBounds } from "./centerline-bounds";

const BOX_HANDLE_ORDER: readonly BoxAnchorV1[] = [
  "top-left",
  "top-center",
  "top-right",
  "middle-right",
  "bottom-right",
  "bottom-center",
  "bottom-left",
  "middle-left",
];
const OPPOSITE_BOX_ANCHORS: Readonly<Record<BoxAnchorV1, BoxAnchorV1>> = {
  "top-left": "bottom-right",
  "top-center": "bottom-center",
  "top-right": "bottom-left",
  "middle-right": "middle-left",
  "bottom-right": "top-left",
  "bottom-center": "top-center",
  "bottom-left": "top-right",
  "middle-left": "middle-right",
};

export const ROTATE_HANDLE_OFFSET_PIXELS = 28;
const HANDLE_OVERLAP_TOLERANCE_PIXELS = 0.01;

export type SelectionHandle =
  | { readonly kind: "scale"; readonly point: PointV1; readonly position: BoxAnchorV1 }
  | { readonly kind: "rotate"; readonly point: PointV1 }
  | {
      readonly endpoint: "start" | "end";
      readonly kind: "linear-endpoint";
      readonly point: PointV1;
    }
  | { readonly kind: "linear-bend"; readonly point: PointV1 }
  | { readonly kind: "coordinate-origin"; readonly point: PointV1 }
  | { readonly axisIndex: number; readonly kind: "coordinate-axis"; readonly point: PointV1 }
  | { readonly kind: "table-header"; readonly point: PointV1 }
  | {
      readonly kind: "table-column";
      readonly point: PointV1;
      readonly separatorIndex: number;
    };

export interface SelectionHandleLayoutOptions {
  readonly frame?: OrientedSelectionFrame | null;
  readonly rotateOffsetPixels?: number;
  readonly zoom: number;
}

export function selectionBounds(elements: readonly SelectedElementGeometry[]): Bounds | null {
  let bounds: Bounds | null = null;
  for (const selected of elements) {
    const current = selectionCenterlineBounds(selected.element, selected.bounds);
    bounds = bounds === null ? current : unionBounds(bounds, current);
  }
  return bounds;
}

export function oppositeElementHandlePoint(element: InkElementV1, position: BoxAnchorV1): PointV1 {
  const bounds = selectionCenterlineBounds({ ...element, rotation: 0 });
  const point = boxPosition(bounds, oppositeBoxAnchor(position));
  return rotatePointClockwise(point, element.pivot, element.rotation);
}

export function oppositeBoxAnchor(position: BoxAnchorV1): BoxAnchorV1 {
  return OPPOSITE_BOX_ANCHORS[position];
}

export function layoutSelectionHandles(
  selected: readonly SelectedElementGeometry[],
  options: SelectionHandleLayoutOptions,
): readonly SelectionHandle[] {
  assertPositiveZoom(options.zoom);
  if (selected.length === 0) {
    return [];
  }
  if (selected.length > 1) {
    return multiSelectionHandles(selected, options);
  }
  const item = selected[0]!;
  if ((item.element.kind === "stroke" || item.element.kind === "text") && options.frame != null) {
    const handles = orientedBoxHandles(options.frame, options.zoom, options.rotateOffsetPixels);
    return item.element.kind === "text" ? handles.filter(visibleTextHandle) : handles;
  }
  return singleElementHandles(item.element, options);
}

export function findSelectionHandle(
  handles: readonly SelectionHandle[],
  pointer: PointV1,
  zoom: number,
  radiusPixels: number,
): SelectionHandle | null {
  assertPositiveZoom(zoom);
  if (!Number.isFinite(radiusPixels) || radiusPixels < 0) {
    throw new RangeError("Handle radius must be a non-negative finite number.");
  }
  let best: SelectionHandle | null = null;
  let bestDistance = Infinity;
  for (const handle of handles) {
    const distance = Math.hypot(pointer.x - handle.point.x, pointer.y - handle.point.y) * zoom;
    if (
      distance <= radiusPixels &&
      (distance < bestDistance ||
        (Math.abs(distance - bestDistance) <= HANDLE_OVERLAP_TOLERANCE_PIXELS &&
          handlePriority(handle) > handlePriority(best)))
    ) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

function handlePriority(handle: SelectionHandle | null): number {
  if (handle?.kind === "coordinate-axis") {
    return 2;
  }
  return handle?.kind === "scale" || handle?.kind === "rotate" || handle === null ? 0 : 1;
}

function multiSelectionHandles(
  selected: readonly SelectedElementGeometry[],
  options: SelectionHandleLayoutOptions,
): SelectionHandle[] {
  if (options.frame !== undefined && options.frame !== null) {
    return orientedBoxHandles(options.frame, options.zoom, options.rotateOffsetPixels);
  }
  const bounds = selectionBounds(selected);
  if (bounds === null) {
    return [];
  }
  return [...boxHandles(bounds), rotateHandle(bounds, options.zoom, options.rotateOffsetPixels)];
}

function orientedBoxHandles(
  frame: OrientedSelectionFrame,
  zoom: number,
  offsetPixels = ROTATE_HANDLE_OFFSET_PIXELS,
): SelectionHandle[] {
  const { points } = frame;
  const positioned: ReadonlyArray<readonly [BoxAnchorV1, PointV1]> = BOX_HANDLE_ORDER.map(
    (position) => [position, selectionFramePoint(frame, position)],
  );
  const [topLeft, topRight] = points;
  return [
    ...positioned.map(([position, point]): SelectionHandle => ({ kind: "scale", point, position })),
    orientedRotateHandle(topLeft, topRight, zoom, offsetPixels, frame.rotation),
  ];
}

function orientedRotateHandle(
  topLeft: PointV1,
  topRight: PointV1,
  zoom: number,
  offsetPixels: number,
  rotation: number,
): Extract<SelectionHandle, { kind: "rotate" }> {
  if (!Number.isFinite(offsetPixels) || offsetPixels < 0) {
    throw new RangeError("Rotation-handle offset must be a non-negative finite number.");
  }
  const delta = { x: topRight.x - topLeft.x, y: topRight.y - topLeft.y };
  const length = Math.hypot(delta.x, delta.y);
  const midpoint = { x: (topLeft.x + topRight.x) / 2, y: (topLeft.y + topRight.y) / 2 };
  if (length === 0) {
    return {
      kind: "rotate",
      point: rotatePointClockwise(
        { x: midpoint.x, y: midpoint.y - offsetPixels / zoom },
        midpoint,
        rotation,
      ),
    };
  }
  const offset = offsetPixels / zoom;
  return {
    kind: "rotate",
    point: {
      x: midpoint.x + (delta.y * offset) / length,
      y: midpoint.y - (delta.x * offset) / length,
    },
  };
}

function singleElementHandles(
  element: InkElementV1,
  options: SelectionHandleLayoutOptions,
): SelectionHandle[] {
  if (
    element.kind === "line" ||
    element.kind === "arrow" ||
    element.kind === "straight-highlighter"
  ) {
    return linearHandles(element);
  }
  const bounds = selectionCenterlineBounds({ ...element, rotation: 0 });
  const points = boxHandles(bounds)
    .filter((handle) => element.kind !== "text" || visibleTextHandle(handle))
    .map((handle) => ({
      kind: handle.kind,
      position: handle.position,
      point: rotatePointClockwise(handle.point, element.pivot, element.rotation),
    }));
  const handles: SelectionHandle[] = [
    ...points,
    rotateHandle(bounds, options.zoom, options.rotateOffsetPixels, element),
  ];
  if (element.kind === "coordinate-system") {
    handles.push({
      kind: "coordinate-origin",
      point: rotatePointClockwise(element.origin, element.pivot, element.rotation),
    });
    element.axes.forEach((axis, axisIndex) => {
      handles.push({
        axisIndex,
        kind: "coordinate-axis",
        point: rotatePointClockwise(axis, element.pivot, element.rotation),
      });
    });
  }
  if (element.kind === "table") {
    const rotate = (point: PointV1) => rotatePointClockwise(point, element.pivot, element.rotation);
    handles.push({
      kind: "table-header",
      point: rotate({
        x: element.x + tableWidth(element) / 2,
        y: element.y + element.headerHeight,
      }),
    });
    tableColumnOffsets(element).forEach((offset, separatorIndex) => {
      handles.push({
        kind: "table-column",
        point: rotate({ x: element.x + offset, y: element.y + element.height / 2 }),
        separatorIndex,
      });
    });
  }
  return handles;
}

function visibleTextHandle(handle: SelectionHandle): boolean {
  return (
    handle.kind !== "scale" ||
    (handle.position !== "top-center" && handle.position !== "bottom-center")
  );
}

function linearHandles(
  element: Extract<InkElementV1, { kind: "arrow" | "line" | "straight-highlighter" }>,
): SelectionHandle[] {
  const rotate = (point: PointV1) => rotatePointClockwise(point, element.pivot, element.rotation);
  const handles: SelectionHandle[] = [
    { endpoint: "start", kind: "linear-endpoint", point: rotate(element.start) },
    { endpoint: "end", kind: "linear-endpoint", point: rotate(element.end) },
  ];
  const midpoint = {
    x: (element.start.x + element.end.x) / 2,
    y: (element.start.y + element.end.y) / 2,
  };
  const curvePoint =
    element.bend === null
      ? midpoint
      : quadraticPoint(element.start, element.bend, element.end, 0.5);
  handles.push({ kind: "linear-bend", point: rotate(curvePoint) });
  return handles;
}

function boxHandles(bounds: Bounds): Array<Extract<SelectionHandle, { kind: "scale" }>> {
  return BOX_HANDLE_ORDER.map((position) => ({
    kind: "scale",
    point: boxPosition(bounds, position),
    position,
  }));
}

function boxPosition(bounds: Bounds, position: BoxAnchorV1): PointV1 {
  let x;
  if (position.includes("left")) {
    x = bounds.minX;
  } else {
    if (position.includes("right")) {
      x = bounds.maxX;
    } else {
      x = (bounds.minX + bounds.maxX) / 2;
    }
  }
  let y;
  if (position.startsWith("top")) {
    y = bounds.minY;
  } else {
    if (position.startsWith("bottom")) {
      y = bounds.maxY;
    } else {
      y = (bounds.minY + bounds.maxY) / 2;
    }
  }
  return { x, y };
}

function rotateHandle(
  bounds: Bounds,
  zoom: number,
  offsetPixels = ROTATE_HANDLE_OFFSET_PIXELS,
  element?: Pick<InkElementV1, "pivot" | "rotation">,
): Extract<SelectionHandle, { kind: "rotate" }> {
  if (!Number.isFinite(offsetPixels) || offsetPixels < 0) {
    throw new RangeError("Rotation-handle offset must be a non-negative finite number.");
  }
  const point = { x: (bounds.minX + bounds.maxX) / 2, y: bounds.minY - offsetPixels / zoom };
  return {
    kind: "rotate",
    point:
      element === undefined ? point : rotatePointClockwise(point, element.pivot, element.rotation),
  };
}

function assertPositiveZoom(zoom: number): void {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    throw new RangeError("Zoom must be positive and finite.");
  }
}

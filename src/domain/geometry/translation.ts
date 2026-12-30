import { type Bounds, addPoints, canonicalPoint } from "./primitives";
import type {
  CoordinateSystemElementV1,
  InkElementV1,
  LinearElementV1,
  PointV1,
  StrokeElementV1,
} from "../schema/types";

import { tableWidth } from "./creation";
import { translatedStroke } from "./stroke-position";

export function translateBounds(bounds: Readonly<Bounds>, delta?: Readonly<PointV1>): Bounds {
  const x = delta?.x ?? 0;
  const y = delta?.y ?? 0;
  return {
    minX: bounds.minX + x,
    minY: bounds.minY + y,
    maxX: bounds.maxX + x,
    maxY: bounds.maxY + y,
  };
}

export function translateElementGeometry(
  element: InkElementV1,
  translation: Readonly<PointV1>,
): InkElementV1 {
  if (translation.x === 0 && translation.y === 0) {
    return element;
  }
  if (element.kind === "stroke") {
    return translateStroke(element, translation);
  }
  if (
    element.kind === "line" ||
    element.kind === "arrow" ||
    element.kind === "straight-highlighter"
  ) {
    return translateLinear(element, translation);
  }
  if (element.kind === "coordinate-system") {
    return translateCoordinateSystem(element, translation);
  }
  const { x, y } = translatePoint(element, translation);
  const width = element.kind === "table" ? tableWidth(element) : element.width;
  return {
    ...element,
    pivot: canonicalPoint({ x: x + width / 2, y: y + element.height / 2 }),
    x,
    y,
  };
}

function translateStroke(
  element: StrokeElementV1,
  translation: Readonly<PointV1>,
): StrokeElementV1 {
  return translatedStroke(element, translation);
}

function translateLinear(
  element: LinearElementV1,
  translation: Readonly<PointV1>,
): LinearElementV1 {
  return {
    ...element,
    bend: element.bend === null ? null : translatePoint(element.bend, translation),
    end: translatePoint(element.end, translation),
    pivot: translatePoint(element.pivot, translation),
    start: translatePoint(element.start, translation),
  };
}

function translateCoordinateSystem(
  element: CoordinateSystemElementV1,
  translation: Readonly<PointV1>,
): CoordinateSystemElementV1 {
  const axes = element.axes.map((point) => translatePoint(point, translation));
  const common = {
    ...element,
    origin: translatePoint(element.origin, translation),
    pivot: translatePoint(element.pivot, translation),
  };
  if (element.dimension === "2d") {
    return { ...common, axes: [axes[0]!, axes[1]!], dimension: "2d" };
  }
  return {
    ...common,
    axes: [axes[0]!, axes[1]!, axes[2]!],
    dimension: "3d",
  };
}

function translatePoint(point: PointV1, translation: Readonly<PointV1>): PointV1 {
  return canonicalPoint(addPoints(point, translation));
}

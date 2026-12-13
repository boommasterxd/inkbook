import type { BoxShapeElementV1, InkElementV1, PointV1 } from "../../../domain/schema/public";
import {
  type TextPaintGeometry,
  prepareTextPaintGeometrySteps,
} from "../../../domain/geometry/text-paint-geometry";
import {
  pointInPolygon,
  pointSegmentDistance,
  quadraticPoint,
  rotatePointClockwise,
} from "../../../domain/geometry/public";
import { shapeVertices, tableColumnOffsets, tableWidth } from "../../../domain/geometry/creation";
import type { PreparedPressureGeometryPort } from "../../../domain/geometry/pressure/prepared-pressure-geometry";
import type { RenderBand } from "../../../domain/commands/render-bands";
import { effectiveStrokeWidth } from "../../../domain/geometry/bounds";
import { hitStroke } from "./stroke-hit-test";
import { pressureStrokeContainsPoint } from "./pressure-hit-test";
import { textRegionTouchesSweep } from "../../../domain/geometry/text-paint-region-distance";

export class HitTestScratch {
  #active = false;
  #element: InkElementV1 | undefined;
  #hitBand: RenderBand | undefined;
  #hitId: string | null = null;
  #hitRank = 0;
  #pointer: PointV1 = { x: 0, y: 0 };
  #tolerance = 0;

  public begin(point: PointV1, pointerType: "mouse" | "pen" | "touch", zoom: number): void {
    this.#active = Number.isFinite(zoom) && zoom > 0;
    this.#element = undefined;
    this.#hitBand = undefined;
    this.#hitId = null;
    this.#hitRank = 0;
    this.#pointer.x = point.x;
    this.#pointer.y = point.y;
    this.#tolerance = this.#active ? hitTolerancePixels(pointerType) / zoom : 0;
  }

  public consider(
    id: string,
    band: RenderBand,
    element: InkElementV1,
    rank: number,
    prepared?: PreparedPressureGeometryPort,
    textGeometry?: TextPaintGeometry,
  ): void {
    if (!this.#active || !this.#canOutrank(band, rank, id)) {
      return;
    }
    if (!elementContainsPoint(element, this.#pointer, this.#tolerance, prepared, textGeometry)) {
      return;
    }
    this.#element = element;
    this.#hitBand = band;
    this.#hitId = id;
    this.#hitRank = rank;
  }

  public finish(): string | null {
    const id = this.#hitId;
    this.#active = false;
    this.#element = undefined;
    this.#hitBand = undefined;
    this.#hitId = null;
    this.#pointer.x = 0;
    this.#pointer.y = 0;
    return id;
  }

  #canOutrank(band: RenderBand, rank: number, id: string): boolean {
    if (this.#hitId === null || this.#hitBand === undefined || this.#element === undefined) {
      return true;
    }
    return (
      (band !== this.#hitBand &&
        (band === "content" || (band === "highlight" && this.#hitBand === "image"))) ||
      (band === this.#hitBand &&
        (rank > this.#hitRank || (rank === this.#hitRank && id.localeCompare(this.#hitId) < 0)))
    );
  }
}

function hitTolerancePixels(pointerType: "mouse" | "pen" | "touch"): number {
  return pointerType === "touch" ? 14 : 8;
}

export function elementContainsPoint(
  element: InkElementV1,
  pagePoint: PointV1,
  tolerance: number,
  prepared?: PreparedPressureGeometryPort,
  textGeometry?: TextPaintGeometry,
): boolean {
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    return false;
  }
  const point = rotatePointClockwise(pagePoint, element.pivot, -element.rotation);
  if (element.kind === "stroke") {
    point.x -= element.offset?.x ?? 0;
    point.y -= element.offset?.y ?? 0;
    return element.style.pressureEnabled
      ? pressureStrokeContainsPoint(element, pagePoint, tolerance, prepared)
      : hitStroke(element, point, tolerance + effectiveStrokeWidth(element) / 2, prepared);
  }
  if (
    element.kind === "line" ||
    element.kind === "arrow" ||
    element.kind === "straight-highlighter"
  ) {
    return linearElementHit(element, point, tolerance);
  }
  if (element.kind === "coordinate-system") {
    return coordinateSystemHit(element, point, tolerance);
  }
  if (element.kind === "table") {
    return tableHit(element, point, tolerance);
  }
  if (element.kind === "image") {
    return imageHit(element, point, tolerance);
  }
  if (element.kind === "text") {
    return textPaintHit(element, point, tolerance, textGeometry);
  }
  const radius = tolerance + element.style.outlineWidth / 2;
  if (element.kind === "ellipse") {
    return ellipseHit(element, point, radius);
  }
  const vertices = shapeVertices(element);
  return (
    polygonOutlineHit(vertices, point, radius) ||
    (element.style.fillColor !== null &&
      element.style.fillOpacity > 0 &&
      pointInPolygon(point, vertices))
  );
}

function imageHit(
  image: Extract<InkElementV1, { kind: "image" }>,
  point: PointV1,
  tolerance: number,
): boolean {
  return (
    point.x >= image.x - tolerance &&
    point.x <= image.x + image.width + tolerance &&
    point.y >= image.y - tolerance &&
    point.y <= image.y + image.height + tolerance
  );
}

function textPaintHit(
  element: Extract<InkElementV1, { kind: "text" }>,
  point: PointV1,
  tolerance: number,
  geometry?: TextPaintGeometry,
): boolean {
  if (geometry === undefined) {
    const steps = prepareTextPaintGeometrySteps(element);
    let next = steps.next();
    while (!next.done) {
      next = steps.next();
    }
    geometry = next.value;
  }
  point.x -= element.x;
  point.y -= element.y;
  const sweep = { startX: point.x, startY: point.y, endX: point.x, endY: point.y };
  let hit = false;
  geometry.query(
    {
      minX: point.x - tolerance,
      minY: point.y - tolerance,
      maxX: point.x + tolerance,
      maxY: point.y + tolerance,
    },
    (region) => {
      hit = textRegionTouchesSweep(region, sweep, tolerance);
      return !hit;
    },
  );
  return hit;
}

function linearElementHit(
  element:
    | Extract<InkElementV1, { kind: "line" }>
    | Extract<InkElementV1, { kind: "arrow" }>
    | Extract<InkElementV1, { kind: "straight-highlighter" }>,
  point: PointV1,
  tolerance: number,
): boolean {
  const width =
    element.kind === "straight-highlighter"
      ? effectiveStrokeWidth(element)
      : element.style.outlineWidth;
  return hitLinear(element.start, element.end, element.bend, point, tolerance + width / 2);
}

function coordinateSystemHit(
  element: Extract<InkElementV1, { kind: "coordinate-system" }>,
  point: PointV1,
  tolerance: number,
): boolean {
  return element.axes.some(
    (axis) =>
      pointSegmentDistance(point, element.origin, axis) <=
      tolerance + element.style.outlineWidth / 2,
  );
}

function tableHit(
  element: Extract<InkElementV1, { kind: "table" }>,
  point: PointV1,
  tolerance: number,
): boolean {
  const right = element.x + tableWidth(element);
  const bottom = element.y + element.height;
  const radius = tolerance + element.style.outlineWidth / 2;
  if (
    Math.abs(point.y - (element.y + element.headerHeight)) <= radius &&
    point.x >= element.x - radius &&
    point.x <= right + radius
  ) {
    return true;
  }
  for (const offset of tableColumnOffsets(element)) {
    const x = element.x + offset;
    if (
      Math.abs(point.x - x) <= radius &&
      point.y >= element.y - radius &&
      point.y <= bottom + radius
    ) {
      return true;
    }
  }
  return false;
}

function hitLinear(
  start: PointV1,
  end: PointV1,
  bend: PointV1 | null,
  point: PointV1,
  radius: number,
): boolean {
  if (bend === null) {
    return pointSegmentDistance(point, start, end) <= radius;
  }
  let previous = start;
  for (let step = 1; step <= 24; step += 1) {
    const current = quadraticPoint(start, bend, end, step / 24);
    if (pointSegmentDistance(point, previous, current) <= radius) {
      return true;
    }
    previous = current;
  }
  return false;
}

function ellipseHit(ellipse: BoxShapeElementV1, point: PointV1, radius: number): boolean {
  const rx = ellipse.width / 2;
  const ry = ellipse.height / 2;
  if (rx === 0 || ry === 0) {
    return (
      pointSegmentDistance(
        point,
        { x: ellipse.x, y: ellipse.y },
        {
          x: ellipse.x + ellipse.width,
          y: ellipse.y + ellipse.height,
        },
      ) <= radius
    );
  }
  const center = { x: ellipse.x + rx, y: ellipse.y + ry };
  const normalized = Math.hypot((point.x - center.x) / rx, (point.y - center.y) / ry);
  const edgeTolerance = radius / Math.max(1, Math.min(rx, ry));
  if (Math.abs(normalized - 1) <= edgeTolerance) {
    return true;
  }
  return ellipse.style.fillColor !== null && ellipse.style.fillOpacity > 0 && normalized < 1;
}

function polygonOutlineHit(vertices: readonly PointV1[], point: PointV1, radius: number): boolean {
  return vertices.some((vertex, index) => {
    const next = vertices[(index + 1) % vertices.length];
    return next !== undefined && pointSegmentDistance(point, vertex, next) <= radius;
  });
}

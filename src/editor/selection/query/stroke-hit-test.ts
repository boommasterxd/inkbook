import type { InkElementV1, PointV1 } from "../../../domain/schema/public";
import {
  STROKE_SIMPLIFICATION_WINDOW,
  simplifyStrokeCenters,
} from "../../../domain/geometry/stroke-simplification";
import { type StrokeCenter, smoothStrokeCenters } from "../../../domain/geometry/stroke-path";
import type { PreparedPressureGeometryPort } from "../../../domain/geometry/pressure/prepared-pressure-geometry";
import { hasStrokeHitGeometry } from "./pressure-hit-test";
import { isStoredStroke } from "../../../domain/elements/stroke-replacement-proof";

const STROKE_HIT_BLOCK_SEGMENTS = 64;
const strokeHitIndexes = new WeakMap<object, StrokeHitIndex>();

interface StrokeHitIndex {
  readonly samples: readonly number[];
  readonly width: number;
  readonly bounds: Float64Array;
  readonly pointCount: number;
}

export function hitStroke(
  stroke: Extract<InkElementV1, { kind: "stroke" }>,
  point: PointV1,
  radius: number,
  prepared?: PreparedPressureGeometryPort,
): boolean {
  const samples = stroke.points;
  if (!hasStrokeHitGeometry(stroke)) {
    return false;
  }
  const radiusSquared = radius * radius;
  if (pointDistanceSquared(point.x, point.y, samples[0]!, samples[1]!) <= radiusSquared) {
    return true;
  }
  const index = getStrokeHitIndex(stroke, prepared);
  for (let block = 0; block * STROKE_HIT_BLOCK_SEGMENTS + 1 < index.pointCount; block += 1) {
    const offset = block * 4;
    if (!blockMayContainPoint(index.bounds, offset, point, radius)) {
      continue;
    }
    const firstPoint = block * STROKE_HIT_BLOCK_SEGMENTS + 1;
    const lastPoint = Math.min(index.pointCount - 1, (block + 1) * STROKE_HIT_BLOCK_SEGMENTS);
    if (hitStrokeBlock(index.samples, point, radiusSquared, firstPoint, lastPoint)) {
      return true;
    }
  }
  return false;
}

function getStrokeHitIndex(
  stroke: Extract<InkElementV1, { kind: "stroke" }>,
  prepared?: PreparedPressureGeometryPort,
): StrokeHitIndex {
  const samples = stroke.points;
  const cacheable = Object.isFrozen(samples) || isOwnedRuntimeStroke(stroke);
  if (cacheable) {
    const cached = strokeHitIndexes.get(samples);
    if (cached?.width === stroke.style.width) {
      return cached;
    }
  }
  const centers = cacheable ? preparedStrokeHitCenters(stroke, prepared) : undefined;
  const created = createStrokeHitIndex(samples, stroke.style.width, centers);
  if (cacheable) {
    strokeHitIndexes.set(samples, created);
  }
  return created;
}

function isOwnedRuntimeStroke(stroke: Extract<InkElementV1, { kind: "stroke" }>): boolean {
  return stroke.points instanceof Float64Array && isStoredStroke(stroke);
}

function preparedStrokeHitCenters(
  stroke: Extract<InkElementV1, { kind: "stroke" }>,
  prepared?: PreparedPressureGeometryPort,
): readonly StrokeCenter[] | undefined {
  // The query is unrotated; prepared centers already contain the stroke rotation.
  if (stroke.rotation !== 0) {
    return undefined;
  }
  if (stroke.offset !== undefined) {
    prepared = prepared?.local?.();
  }
  if (prepared?.readCenters === undefined) {
    return undefined;
  }
  const windows: (readonly StrokeCenter[])[] = [];
  const count = stroke.points.length / 3;
  for (let start = 0; start < count; start += STROKE_SIMPLIFICATION_WINDOW) {
    const window = prepared.readCenters(start / STROKE_SIMPLIFICATION_WINDOW);
    if (window === undefined) {
      return undefined;
    }
    windows.push(window);
    if (start + STROKE_SIMPLIFICATION_WINDOW >= count - 1) {
      break;
    }
  }
  return windows.flatMap((window, index) => (index === 0 ? window : window.slice(1)));
}

function createStrokeHitIndex(
  input: ArrayLike<number>,
  width: number,
  centers?: readonly StrokeCenter[],
): StrokeHitIndex {
  const samples = (
    centers ?? simplifyStrokeCenters(smoothStrokeCenters(input), width, false)
  ).flatMap((center) => [center.x, center.y, center.pressure]);
  const pointCount = samples.length / 3;
  const blockCount = Math.ceil(Math.max(0, pointCount - 1) / STROKE_HIT_BLOCK_SEGMENTS);
  const bounds = new Float64Array(blockCount * 4);
  for (let block = 0; block < blockCount; block += 1) {
    const firstPoint = block * STROKE_HIT_BLOCK_SEGMENTS;
    const lastPoint = Math.min(pointCount - 1, (block + 1) * STROKE_HIT_BLOCK_SEGMENTS);
    writeStrokeBlockBounds(samples, bounds, block * 4, firstPoint, lastPoint);
  }
  return { bounds, pointCount, samples, width };
}

function writeStrokeBlockBounds(
  samples: readonly number[],
  bounds: Float64Array,
  offset: number,
  firstPoint: number,
  lastPoint: number,
): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let point = firstPoint; point <= lastPoint; point += 1) {
    const sample = point * 3;
    const x = samples[sample]!;
    const y = samples[sample + 1]!;
    if (x < minX) {
      minX = x;
    }
    if (y < minY) {
      minY = y;
    }
    if (x > maxX) {
      maxX = x;
    }
    if (y > maxY) {
      maxY = y;
    }
  }
  bounds[offset] = minX;
  bounds[offset + 1] = minY;
  bounds[offset + 2] = maxX;
  bounds[offset + 3] = maxY;
}

function blockMayContainPoint(
  bounds: Float64Array,
  offset: number,
  point: PointV1,
  radius: number,
): boolean {
  return (
    point.x >= bounds[offset]! - radius &&
    point.y >= bounds[offset + 1]! - radius &&
    point.x <= bounds[offset + 2]! + radius &&
    point.y <= bounds[offset + 3]! + radius
  );
}

function hitStrokeBlock(
  samples: readonly number[],
  point: PointV1,
  radiusSquared: number,
  firstPoint: number,
  lastPoint: number,
): boolean {
  let previousSample = (firstPoint - 1) * 3;
  for (let sample = firstPoint * 3; sample <= lastPoint * 3; sample += 3) {
    if (
      segmentDistanceSquared(
        point,
        samples[previousSample]!,
        samples[previousSample + 1]!,
        samples[sample]!,
        samples[sample + 1]!,
      ) <= radiusSquared
    ) {
      return true;
    }
    previousSample = sample;
  }
  return false;
}

function segmentDistanceSquared(
  point: PointV1,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): number {
  const dx = endX - startX;
  const dy = endY - startY;
  const squaredLength = dx * dx + dy * dy;
  const ratio =
    squaredLength === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - startX) * dx + (point.y - startY) * dy) / squaredLength),
        );
  return pointDistanceSquared(point.x, point.y, startX + ratio * dx, startY + ratio * dy);
}

function pointDistanceSquared(
  leftX: number,
  leftY: number,
  rightX: number,
  rightY: number,
): number {
  const dx = leftX - rightX;
  const dy = leftY - rightY;
  return dx * dx + dy * dy;
}

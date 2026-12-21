import type { PressureBoundaryArc, PressureBoundaryLine } from "./pressure-joins";
import type { PointV1 } from "../../schema/types";
import type { PreparedPressureBoundary } from "./pressure-boundary-scalars";
import { boundsContainPoint } from "../primitives";
import { pressureArcPoint } from "./pressure-joins";

export type PressureBoundarySegment = PressureBoundaryLine | PressureBoundaryArc;
interface BoundaryClip {
  readonly edge: PreparedPressureBoundary;
  readonly cuts: number[];
}

const TURN = 2 * Math.PI;

export function pressureBoundaryPoint(
  boundary: PressureBoundarySegment,
  fraction: number,
  initialAngle?: number,
): PointV1 {
  if (boundary.kind === "arc") {
    return pressureArcPoint(boundary, fraction, initialAngle);
  }
  return {
    x: boundary.start.x + (boundary.end.x - boundary.start.x) * fraction,
    y: boundary.start.y + (boundary.end.y - boundary.start.y) * fraction,
  };
}

/** Coordinate roundoff, not an approximation tolerance for the rendered contour. */
function roundoff(first: PointV1, second: PointV1, third: PointV1, fourth = first): number {
  const scale = Math.max(
    1,
    Math.abs(first.x),
    Math.abs(first.y),
    Math.abs(second.x),
    Math.abs(second.y),
    Math.abs(third.x),
    Math.abs(third.y),
    Math.abs(fourth.x),
    Math.abs(fourth.y),
  );
  return 32 * Number.EPSILON * scale;
}

function withinRoundoff(first: PointV1, second: PointV1, epsilon: number): boolean {
  const dx = first.x - second.x;
  const dy = first.y - second.y;
  return withinRoundoffDelta(dx, dy, epsilon);
}

function withinRoundoffDelta(dx: number, dy: number, epsilon: number): boolean {
  // A Euclidean distance cannot be smaller than either coordinate difference.
  return Math.abs(dx) <= epsilon && Math.abs(dy) <= epsilon && Math.hypot(dx, dy) <= epsilon;
}

export function pressureBoundaryParameter(
  edge: PreparedPressureBoundary,
  point: PointV1,
): number | undefined {
  const boundary = edge.segment;
  const epsilon =
    32 * Number.EPSILON * Math.max(edge.endpointScale, Math.abs(point.x), Math.abs(point.y));
  if (withinRoundoff(point, boundary.start, epsilon)) {
    return 0;
  }
  if (withinRoundoff(point, boundary.end, epsilon)) {
    return 1;
  }
  if (boundary.kind === "arc") {
    return arcParameter(boundary, point, epsilon, edge);
  }
  const dx = boundary.end.x - boundary.start.x;
  const dy = boundary.end.y - boundary.start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return undefined;
  }
  const fraction =
    ((point.x - boundary.start.x) * dx + (point.y - boundary.start.y) * dy) / lengthSquared;
  if (fraction < 0 || fraction > 1) {
    return undefined;
  }
  return withinRoundoffDelta(
    boundary.start.x + dx * fraction - point.x,
    boundary.start.y + dy * fraction - point.y,
    epsilon,
  )
    ? fraction
    : undefined;
}

function arcParameter(
  arc: PressureBoundaryArc,
  point: PointV1,
  epsilon: number,
  edge: PreparedPressureBoundary,
): number | undefined {
  const dx = arc.center.x - point.x;
  const dy = arc.center.y - point.y;
  const axisDistance = Math.max(Math.abs(dx), Math.abs(dy));
  if (arc.sweep === 0 || axisDistance - arc.radius > epsilon) {
    return undefined;
  }
  const squared = dx * dx + dy * dy;
  const outer = arc.radius + 8 * epsilon;
  const inner = Math.max(0, arc.radius - 8 * epsilon);
  const margin = 64 * Number.EPSILON * Math.max(1, squared, outer * outer);
  if (
    squared > outer * outer + margin ||
    squared < inner * inner - margin ||
    Math.abs(Math.hypot(dx, dy) - arc.radius) > epsilon
  ) {
    return undefined;
  }
  const initial = edge.initialAngle;
  const angle = Math.atan2(point.y - arc.center.y, point.x - arc.center.x);
  const sign = edge.sweepSign;
  const travel = ((((angle - initial) * sign) % TURN) + TURN) % TURN;
  const fraction = travel / edge.absoluteSweep;
  return fraction <= 1 ? fraction : undefined;
}

/** Collect only interior cuts of the clipped boundary. The interval sweep skips repeated cuts. */
export function appendPressureBoundaryCuts(
  clip: BoundaryClip,
  other: PreparedPressureBoundary,
): void {
  const { edge, cuts } = clip;
  const { segment: first, bounds: extent } = edge;
  const { segment: second, bounds: secondBounds } = other;
  if (separatedCarriers(first, second)) {
    return;
  }
  addInteriorEndpoints(clip, second);
  for (const point of intersectionPoints(first, second)) {
    if (!boundsContainPoint(extent, point) || !boundsContainPoint(secondBounds, point)) {
      continue;
    }
    const a = pressureBoundaryParameter(edge, point);
    if (a === undefined || a === 0 || a === 1) {
      continue;
    }
    if (pressureBoundaryParameter(other, point) !== undefined) {
      cuts.push(a);
    }
  }
}

/** Conservative carrier rejection before endpoint and arc parameter checks. */
function separatedCarriers(
  first: PressureBoundarySegment,
  second: PressureBoundarySegment,
): boolean {
  if (first.kind === "line") {
    return second.kind === "line" ? false : lineMissesCircle(first, second);
  }
  if (second.kind === "line") {
    return lineMissesCircle(second, first);
  }
  const dx = first.center.x - second.center.x;
  const dy = first.center.y - second.center.y;
  const squared = dx * dx + dy * dy;
  const error = roundoff(first.center, second.center, first.start, second.start);
  const maximum = first.radius + second.radius + 8 * error;
  const minimum = Math.max(0, Math.abs(first.radius - second.radius) - 8 * error);
  const margin = 64 * Number.EPSILON * Math.max(1, squared, maximum * maximum);
  return squared > maximum * maximum + margin || squared < minimum * minimum - margin;
}

function lineMissesCircle(line: PressureBoundaryLine, arc: PressureBoundaryArc): boolean {
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return false;
  }
  const cx = arc.center.x - line.start.x;
  const cy = arc.center.y - line.start.y;
  const cross = cx * dy - cy * dx;
  const error = roundoff(line.start, line.end, arc.center);
  const radius = arc.radius + 8 * error;
  const limit = radius * radius * lengthSquared;
  const margin = 64 * Number.EPSILON * Math.max(1, cross * cross, limit);
  return cross * cross > limit + margin;
}

function addInteriorEndpoints(clip: BoundaryClip, second: PressureBoundarySegment): void {
  // The first boundary's own endpoints never subdivide its surviving intervals.
  for (let fraction = 0; fraction <= 1; fraction += 1) {
    const point = fraction === 0 ? second.start : second.end;
    if (!boundsContainPoint(clip.edge.bounds, point)) {
      continue;
    }
    const parameter = pressureBoundaryParameter(clip.edge, point);
    if (parameter !== undefined && parameter > 0 && parameter < 1) {
      clip.cuts.push(parameter);
    }
  }
}

function intersectionPoints(
  first: PressureBoundarySegment,
  second: PressureBoundarySegment,
): readonly PointV1[] {
  if (first.kind === "line") {
    return second.kind === "line" ? lineLine(first, second) : lineArc(first, second);
  }
  return second.kind === "line" ? lineArc(second, first) : arcArc(first, second);
}

function lineLine(first: PressureBoundaryLine, second: PressureBoundaryLine): readonly PointV1[] {
  const dx = first.end.x - first.start.x;
  const dy = first.end.y - first.start.y;
  const ex = second.end.x - second.start.x;
  const ey = second.end.y - second.start.y;
  const determinant = dx * ey - dy * ex;
  if (determinant === 0) {
    return [];
  }
  const x = second.start.x - first.start.x;
  const y = second.start.y - first.start.y;
  const fraction = (x * ey - y * ex) / determinant;
  return [pressureBoundaryPoint(first, fraction)];
}

function lineArc(line: PressureBoundaryLine, arc: PressureBoundaryArc): readonly PointV1[] {
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    return [];
  }
  const ux = dx / length;
  const uy = dy / length;
  const cx = arc.center.x - line.start.x;
  const cy = arc.center.y - line.start.y;
  const along = cx * ux + cy * uy;
  const perpendicular = cx * uy - cy * ux;
  const epsilon = roundoff(line.start, line.end, arc.center);
  if (Math.abs(perpendicular) > arc.radius + epsilon) {
    return [];
  }
  const offset = Math.sqrt(
    Math.max(0, (arc.radius - Math.abs(perpendicular)) * (arc.radius + Math.abs(perpendicular))),
  );
  const middle = { x: line.start.x + along * ux, y: line.start.y + along * uy };
  if (offset === 0) {
    return [middle];
  }
  return [
    { x: middle.x - offset * ux, y: middle.y - offset * uy },
    { x: middle.x + offset * ux, y: middle.y + offset * uy },
  ];
}

function arcArc(first: PressureBoundaryArc, second: PressureBoundaryArc): readonly PointV1[] {
  const dx = second.center.x - first.center.x;
  const dy = second.center.y - first.center.y;
  const epsilon = roundoff(first.center, second.center, first.start, second.start);
  const maximumSeparation = first.radius + second.radius + epsilon;
  if (Math.max(Math.abs(dx), Math.abs(dy)) > maximumSeparation) {
    return [];
  }
  const separation = Math.hypot(dx, dy);
  if (separation <= epsilon) {
    return [];
  }
  if (separation > maximumSeparation) {
    return [];
  }
  if (separation < Math.abs(first.radius - second.radius) - epsilon) {
    return [];
  }
  const along =
    (separation + ((first.radius - second.radius) * (first.radius + second.radius)) / separation) /
    2;
  const height = Math.sqrt(Math.max(0, (first.radius - along) * (first.radius + along)));
  const middle = {
    x: first.center.x + (along * dx) / separation,
    y: first.center.y + (along * dy) / separation,
  };
  if (height === 0) {
    return [middle];
  }
  return [
    { x: middle.x - (height * dy) / separation, y: middle.y + (height * dx) / separation },
    { x: middle.x + (height * dy) / separation, y: middle.y - (height * dx) / separation },
  ];
}

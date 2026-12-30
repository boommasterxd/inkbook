import {
  type PreparedPressureBoundary,
  preparePressureBoundary,
} from "./pressure-boundary-scalars";
import {
  type PressureBoundarySegment,
  appendPressureBoundaryCuts,
  pressureBoundaryParameter,
  pressureBoundaryPoint,
} from "./pressure-boundary-intersections";
import type { PressureCapsule, PressureDisk } from "./pressure-joins";
import type { PointV1 } from "../../schema/types";
export { pressureShapeBoundary } from "./pressure-joins";
import { boundsContainPoint } from "../primitives";
import { pressureCapsuleContains } from "./pressure-capsule-containment";
import { pressureChainContour } from "./pressure-chain-contour";
import { pressureShapeBoundary } from "./pressure-joins";
import { stitchPressureContours } from "./pressure-contour-stitching";

export const MAX_PRESSURE_UNION_SHAPES = 64;
/** Bounded geometry/cancellation intervals; consumers still use the shared time budget. */
export const PRESSURE_PREPARATION_CHECK_INTERVAL = 16;
// Cap exact-union effort linearly in input size; native capsules preserve identical fill.
export const PRESSURE_UNION_OPERATIONS_PER_SHAPE = 512;

export interface PressureUnionWork {
  intersectionTests: number;
  containmentTests: number;
  boundaryTests: number;
  intervalTests: number;
  peakIntervals: number;
  visibleFragments: number;
}

export interface PressureUnionResult {
  readonly contours: readonly (readonly PressureBoundarySegment[])[];
  readonly usedFallback: boolean;
  readonly work: Readonly<PressureUnionWork>;
}

type Shape = PressureCapsule | PressureDisk;
interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
interface Source {
  readonly index: number;
  readonly shape: Shape;
  readonly boundaries: readonly PressureBoundarySegment[];
  readonly bounds: Bounds;
  readonly edges: readonly PreparedPressureBoundary[];
}
interface UnionContext {
  readonly work: PressureUnionWork;
  readonly maximumOperations: number;
  inspectedIntervals: number;
}
interface Interval {
  first: number;
  last: number;
}
interface BoundaryClip {
  readonly edge: PreparedPressureBoundary;
  readonly cuts: number[];
  source: Source;
  earlier: boolean;
  readonly context: UnionContext;
}
const PARAMETER_ERROR = 64 * Number.EPSILON;

/** Exact convex-capsule union in a fixed-capacity window, with a lossless fallback. */
export function* iteratePressureUnion(
  shapes: readonly Shape[],
): Generator<void, PressureUnionResult> {
  const fast = pressureUnionFastPath(shapes);
  if (fast !== undefined) {
    return fast;
  }
  const work = emptyUnionWork();
  const context: UnionContext = {
    work,
    maximumOperations: shapes.length * PRESSURE_UNION_OPERATIONS_PER_SHAPE,
    inspectedIntervals: 0,
  };
  return yield* prepareUnion(shapes, context);
}

/** Classify regular geometry without entering exact clipping or allocating its scratch state. */
export function pressureUnionFastPath(shapes: readonly Shape[]): PressureUnionResult | undefined {
  if (shapes.length > MAX_PRESSURE_UNION_SHAPES) {
    throw new RangeError("Pressure union capacity exceeded");
  }
  const chain = pressureChainContour(shapes);
  if (chain !== undefined) {
    return { contours: [chain], usedFallback: false, work: emptyUnionWork() };
  }
  const single = shapes.length === 1 ? shapes[0] : undefined;
  if (
    single !== undefined &&
    (single.kind === "capsule" ||
      2 * single.radius > endpointTolerance([{ bounds: shapeBounds(single) }]))
  ) {
    return {
      contours: [mergeContour(pressureShapeBoundary(single))],
      usedFallback: false,
      work: emptyUnionWork(),
    };
  }
  return undefined;
}

function emptyUnionWork(): PressureUnionWork {
  return {
    intersectionTests: 0,
    containmentTests: 0,
    boundaryTests: 0,
    intervalTests: 0,
    peakIntervals: 0,
    visibleFragments: 0,
  };
}

function* prepareUnion(
  shapes: readonly Shape[],
  context: UnionContext,
): Generator<void, PressureUnionResult> {
  const { work } = context;
  const sources = shapes.map((shape, index) => {
    const boundaries = pressureShapeBoundary(shape);
    return {
      index,
      shape,
      boundaries,
      bounds: shapeBounds(shape),
      edges: boundaries.map(preparePressureBoundary),
    };
  });
  const visible: PressureBoundarySegment[] = [];
  const candidates: Source[] = [];
  for (const source of sources) {
    collectCandidates(source, sources, candidates);
    for (const edge of source.edges) {
      const intervals = yield* clipBoundary(edge, source, candidates, context);
      if (intervals === undefined) {
        return fallback(sources, work);
      }
      for (const interval of intervals) {
        visible.push(boundarySlice(edge, interval));
        work.visibleFragments += 1;
        if (visible.length > shapes.length * 16) {
          return fallback(sources, work);
        }
      }
    }
  }
  const contours = yield* stitchPressureContours(
    visible,
    endpointTolerance(sources),
    PRESSURE_PREPARATION_CHECK_INTERVAL,
  );
  if (contours === undefined) {
    return fallback(sources, work);
  }
  const merged = contours.map(mergeContour);
  const commands = merged.reduce(
    (count, contour) =>
      count +
      2 +
      contour.reduce(
        (total, edge) =>
          total + (edge.kind === "line" ? 1 : Math.ceil(Math.abs(edge.sweep) / (Math.PI / 2))),
        0,
      ),
    0,
  );
  return commands > shapes.length * 16
    ? fallback(sources, work)
    : { contours: merged, usedFallback: false, work };
}

/** Reject once for all edges. Include the exact padding used by each edge's narrow test. */
function collectCandidates(owner: Source, sources: readonly Source[], candidates: Source[]): void {
  const bounds = { ...owner.edges[0]!.bounds };
  for (let index = 1; index < owner.edges.length; index += 1) {
    const edge = owner.edges[index]!.bounds;
    bounds.minX = Math.min(bounds.minX, edge.minX);
    bounds.minY = Math.min(bounds.minY, edge.minY);
    bounds.maxX = Math.max(bounds.maxX, edge.maxX);
    bounds.maxY = Math.max(bounds.maxY, edge.maxY);
  }
  candidates.length = 0;
  for (const source of sources) {
    if (source !== owner && overlaps(bounds, source.bounds)) {
      candidates.push(source);
    }
  }
}

function fallback(sources: readonly Source[], work: PressureUnionWork): PressureUnionResult {
  return { contours: sources.map((source) => source.boundaries), usedFallback: true, work };
}

function* clipBoundary(
  edge: PreparedPressureBoundary,
  owner: Source,
  candidates: readonly Source[],
  context: UnionContext,
): Generator<void, Interval[] | undefined> {
  const { work } = context;
  let intervals = [{ first: 0, last: 1 }];
  let next: Interval[] = [];
  const cuts: number[] = [];
  const clip: BoundaryClip = {
    edge,
    cuts,
    source: owner,
    earlier: false,
    context,
  };
  for (let other = 0; other < candidates.length && intervals.length > 0; other += 1) {
    const source = candidates[other]!;
    if (!overlaps(edge.bounds, source.bounds)) {
      continue;
    }
    if (cuts.length > 0) {
      cuts.length = 0;
    }
    for (const otherEdge of source.edges) {
      if (!overlaps(edge.bounds, otherEdge.bounds)) {
        continue;
      }
      work.intersectionTests += 1;
      appendPressureBoundaryCuts(clip, otherEdge);
    }
    if (cuts.length > 1) {
      cuts.sort((a, b) => a - b);
    }
    if (next.length === 1) {
      next.pop();
    } else if (next.length > 0) {
      next.length = 0;
    }
    clip.source = source;
    clip.earlier = source.index < owner.index;
    for (const interval of intervals) {
      retainCutIntervals(next, interval, cuts, clip);
      if (operationCount(work) > context.maximumOperations) {
        return undefined;
      }
      if (++context.inspectedIntervals % PRESSURE_PREPARATION_CHECK_INTERVAL === 0) {
        yield;
      }
    }
    work.peakIntervals = Math.max(work.peakIntervals, next.length);
    const previous = intervals;
    intervals = next;
    next = previous;
  }
  yield;
  return intervals;
}

function retainCutIntervals(
  output: Interval[],
  interval: Interval,
  cuts: readonly number[],
  clip: BoundaryClip,
): void {
  let { first } = interval;
  for (const cut of cuts) {
    if (cut <= first + PARAMETER_ERROR || cut >= interval.last - PARAMETER_ERROR) {
      continue;
    }
    retainInterval(output, first, cut, clip);
    first = cut;
  }
  retainInterval(output, first, interval.last, clip);
}

function operationCount(work: PressureUnionWork): number {
  return work.intersectionTests + work.containmentTests + work.boundaryTests + work.intervalTests;
}

function retainInterval(output: Interval[], first: number, last: number, clip: BoundaryClip): void {
  const { edge, source, earlier, context } = clip;
  const boundary = edge.segment;
  const { work } = context;
  work.intervalTests += 1;
  if (last - first <= PARAMETER_ERROR) {
    return;
  }
  const point = pressureBoundaryPoint(boundary, (first + last) / 2, edge.initialAngle);
  if (covered(boundary, point, source, earlier, context)) {
    return;
  }
  const previous = output[output.length - 1];
  if (previous !== undefined && Math.abs(previous.last - first) <= PARAMETER_ERROR) {
    previous.last = last;
  } else {
    output.push({ first, last });
  }
}

function covered(
  boundary: PressureBoundarySegment,
  point: PointV1,
  source: Source,
  earlier: boolean,
  context: UnionContext,
): boolean {
  const { work } = context;
  for (const edge of source.edges) {
    if (!boundsContainPoint(edge.bounds, point)) {
      continue;
    }
    work.boundaryTests += 1;
    if (pressureBoundaryParameter(edge, point) === undefined) {
      continue;
    }
    const incoming = tangent(boundary, point);
    const adjacent = tangent(edge.segment, point);
    if (incoming.x * adjacent.x + incoming.y * adjacent.y < 0) {
      return true;
    }
    return earlier;
  }
  work.containmentTests += 1;
  return contains(source.shape, point);
}

function contains(shape: Shape, point: PointV1): boolean {
  if (shape.kind === "capsule") {
    return pressureCapsuleContains(shape, point, false);
  }
  const distance = Math.hypot(point.x - shape.center.x, point.y - shape.center.y);
  return distance < shape.radius;
}

function mergeContour(contour: readonly PressureBoundarySegment[]): PressureBoundarySegment[] {
  const result: PressureBoundarySegment[] = [];
  for (const segment of contour) {
    const previous = result[result.length - 1];
    const merged = previous === undefined ? undefined : mergeNeighbors(previous, segment);
    if (merged === undefined) {
      result.push(segment);
    } else {
      result[result.length - 1] = merged;
    }
  }
  if (result.length < 2) {
    return result;
  }
  const closing = mergeNeighbors(result[result.length - 1]!, result[0]!);
  if (closing !== undefined) {
    result[0] = closing;
    result.pop();
  }
  return result;
}

function mergeNeighbors(
  first: PressureBoundarySegment,
  last: PressureBoundarySegment,
): PressureBoundarySegment | undefined {
  if (first.kind !== "arc" || last.kind !== "arc") {
    return undefined;
  }
  if (
    first.center.x !== last.center.x ||
    first.center.y !== last.center.y ||
    first.radius !== last.radius ||
    Math.sign(first.sweep) !== Math.sign(last.sweep)
  ) {
    return undefined;
  }
  const sweep = first.sweep + last.sweep;
  return Math.abs(sweep) <= 2 * Math.PI + PARAMETER_ERROR
    ? { ...first, end: last.end, sweep }
    : undefined;
}

function tangent(boundary: PressureBoundarySegment, point: PointV1): PointV1 {
  if (boundary.kind === "line") {
    return { x: boundary.end.x - boundary.start.x, y: boundary.end.y - boundary.start.y };
  }
  const sign = Math.sign(boundary.sweep);
  return { x: (boundary.center.y - point.y) * sign, y: (point.x - boundary.center.x) * sign };
}

function boundarySlice(
  edge: PreparedPressureBoundary,
  interval: Interval,
): PressureBoundarySegment {
  const boundary = edge.segment;
  const start = pressureBoundaryPoint(boundary, interval.first, edge.initialAngle);
  const end = pressureBoundaryPoint(boundary, interval.last, edge.initialAngle);
  return boundary.kind === "line"
    ? { kind: "line", start, end }
    : { ...boundary, start, end, sweep: boundary.sweep * (interval.last - interval.first) };
}

function shapeBounds(shape: Shape): Bounds {
  const first = shape.kind === "dot" ? shape : shape.start;
  const last = shape.kind === "dot" ? shape : shape.end;
  return {
    minX: Math.min(first.center.x - first.radius, last.center.x - last.radius),
    minY: Math.min(first.center.y - first.radius, last.center.y - last.radius),
    maxX: Math.max(first.center.x + first.radius, last.center.x + last.radius),
    maxY: Math.max(first.center.y + first.radius, last.center.y + last.radius),
  };
}

function overlaps(first: Bounds, second: Bounds): boolean {
  return (
    first.minX <= second.maxX &&
    first.maxX >= second.minX &&
    first.minY <= second.maxY &&
    first.maxY >= second.minY
  );
}

function endpointTolerance(sources: readonly { readonly bounds: Bounds }[]): number {
  let magnitude = 1;
  for (const { bounds } of sources) {
    magnitude = Math.max(
      magnitude,
      Math.abs(bounds.minX),
      Math.abs(bounds.minY),
      Math.abs(bounds.maxX),
      Math.abs(bounds.maxY),
    );
  }
  return Math.max(1e-10, 128 * Number.EPSILON * magnitude);
}

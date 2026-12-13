import type { PointV1 } from "../../schema/types";
import type { PressureBoundarySegment } from "./pressure-boundary-intersections";

interface Edge {
  readonly boundary: PressureBoundarySegment;
  readonly start: number;
  readonly end: number;
  used: boolean;
}
interface Node {
  readonly point: PointV1;
  readonly outgoing: number[];
  incoming: number;
}

export function* stitchPressureContours(
  boundaries: readonly PressureBoundarySegment[],
  tolerance: number,
  checkInterval: number,
): Generator<void, PressureBoundarySegment[][] | undefined> {
  const nodes: Node[] = [];
  const buckets = new Map<number, Map<number, number[]>>();
  const edges: Edge[] = [];
  for (let index = 0; index < boundaries.length; index += 1) {
    const boundary = boundaries[index]!;
    const start = nodeFor(boundary.start, nodes, buckets, tolerance);
    const end = nodeFor(boundary.end, nodes, buckets, tolerance);
    nodes[start]!.outgoing.push(index);
    nodes[end]!.incoming += 1;
    edges.push({
      boundary: { ...boundary, start: nodes[start]!.point, end: nodes[end]!.point },
      start,
      end,
      used: false,
    });
    if ((index + 1) % checkInterval === 0) {
      yield;
    }
  }
  if (nodes.some((node) => node.incoming !== node.outgoing.length)) {
    return undefined;
  }
  const contours: PressureBoundarySegment[][] = [];
  for (const edge of edges) {
    if (edge.used) {
      continue;
    }
    const contour = yield* traceContour(edge, edges, nodes, checkInterval);
    if (contour === undefined) {
      return undefined;
    }
    contours.push(contour);
    yield;
  }
  return contours;
}

function* traceContour(
  first: Edge,
  edges: Edge[],
  nodes: readonly Node[],
  checkInterval: number,
): Generator<void, PressureBoundarySegment[] | undefined> {
  const contour: PressureBoundarySegment[] = [];
  let current = first;
  do {
    if (current.used) {
      return undefined;
    }
    current.used = true;
    contour.push(current.boundary);
    if (current.end === first.start) {
      return contour;
    }
    const next = nodes[current.end]!.outgoing.find((index) => !edges[index]!.used);
    if (next === undefined) {
      return undefined;
    }
    current = edges[next]!;
    if (contour.length % checkInterval === 0) {
      yield;
    }
  } while (contour.length <= edges.length);
  return undefined;
}

function nodeFor(
  point: PointV1,
  nodes: Node[],
  buckets: Map<number, Map<number, number[]>>,
  tolerance: number,
): number {
  const x = Math.floor(point.x / tolerance);
  const y = Math.floor(point.y / tolerance);
  for (let dx = -1; dx <= 1; dx += 1) {
    const column = buckets.get(x + dx);
    if (column === undefined) {
      continue;
    }
    for (let dy = -1; dy <= 1; dy += 1) {
      const candidates = column.get(y + dy);
      if (candidates === undefined) {
        continue;
      }
      for (const index of candidates) {
        const candidate = nodes[index]!.point;
        if (Math.hypot(point.x - candidate.x, point.y - candidate.y) <= tolerance) {
          return index;
        }
      }
    }
  }
  const index = nodes.length;
  nodes.push({ point, outgoing: [], incoming: 0 });
  let column = buckets.get(x);
  if (column === undefined) {
    column = new Map();
    buckets.set(x, column);
  }
  const bucket = column.get(y);
  if (bucket === undefined) {
    column.set(y, [index]);
  } else {
    bucket.push(index);
  }
  return index;
}

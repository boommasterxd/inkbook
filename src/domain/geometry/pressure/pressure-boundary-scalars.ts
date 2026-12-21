import type { PressureBoundaryArc, PressureBoundaryLine } from "./pressure-joins";
import type { Bounds } from "../primitives";
import { pressureArcBounds } from "./pressure-arc-bounds";
import { pressureLineBounds } from "./pressure-line-bounds";

type Boundary = PressureBoundaryLine | PressureBoundaryArc;

// At most 64 shapes per union, with four boundaries per capsule and two per disk.
export const MAX_PRESSURE_BOUNDARY_SCALAR_ENTRIES = 256;

/** Owned by one union window. Keep derived values off the shared input geometry. */
export interface PreparedPressureBoundary {
  readonly segment: Boundary;
  readonly bounds: Bounds;
  readonly endpointScale: number;
  readonly initialAngle: number;
  readonly absoluteSweep: number;
  readonly sweepSign: number;
}

export function preparePressureBoundary(segment: Boundary): PreparedPressureBoundary {
  const { start, end } = segment;
  const initialAngle =
    segment.kind === "arc" ? Math.atan2(start.y - segment.center.y, start.x - segment.center.x) : 0;
  const sweep = segment.kind === "arc" ? segment.sweep : 0;
  return {
    segment,
    bounds:
      segment.kind === "arc"
        ? pressureArcBounds(segment, initialAngle)
        : pressureLineBounds(segment),
    endpointScale: Math.max(
      1,
      Math.abs(start.x),
      Math.abs(start.y),
      Math.abs(end.x),
      Math.abs(end.y),
    ),
    initialAngle,
    absoluteSweep: Math.abs(sweep),
    sweepSign: Math.sign(sweep),
  };
}

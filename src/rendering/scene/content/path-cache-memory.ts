import {
  type PressureWindow,
  pressureWindowRetainedBytes,
} from "../../../domain/geometry/pressure/pressure-window";
import type { SvgPathPart } from "../../../domain/geometry/element-path";

const PATH_PART_OVERHEAD_BYTES = 48;
export const SHARED_LOOKUP_OVERHEAD_BYTES = 128;
const SHARED_SIGNATURE_OVERHEAD_BYTES = 144;

export function pathBytes(parts: readonly SvgPathPart[]): number {
  return parts.reduce((total, part) => total + part.d.length * 2 + PATH_PART_OVERHEAD_BYTES, 0);
}

export function sharedPathBytes(
  points: { readonly length: number },
  signature: string,
  parts: readonly SvgPathPart[],
  windows: readonly PressureWindow[],
): number {
  return (
    SHARED_LOOKUP_OVERHEAD_BYTES +
    SHARED_SIGNATURE_OVERHEAD_BYTES +
    points.length * 8 +
    signature.length * 2 +
    pathBytes(parts) +
    windows.reduce((total, window) => total + pressureWindowRetainedBytes(window), 0)
  );
}

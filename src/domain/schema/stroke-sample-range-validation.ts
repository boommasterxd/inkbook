import {
  type ValidationContext,
  assertGeometryNumber,
  assertUnitInterval,
  fail,
} from "./validation-internals";
import { isCanonicalGeometryNumber, isCanonicalUnitIntervalNumber } from "./canonical";
import type { PointV1 } from "./types";
import type { StrokeSampleExtrema } from "./stroke-sample-extrema";

// One indivisible validation leaf; the producer controls its bounded triple range.
export function assertStrokeSampleRange(
  value: unknown[] | Float64Array,
  path: string,
  context: ValidationContext,
  offset: PointV1 | undefined,
  range: { readonly start: number; readonly end: number },
): StrokeSampleExtrema {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const maximum = context.limits.absoluteCoordinate;
  for (let index = range.start; index < range.end; index += 3) {
    const x: unknown = value[index];
    const y: unknown = value[index + 1];
    const pressure: unknown = value[index + 2];
    // Construct indexed diagnostics only on the exceptional path.
    if (!isCanonicalGeometryNumber(x) || Math.abs(x) > maximum) {
      assertGeometryNumber(x, `${path}[${index}]`, maximum);
    }
    if (!isCanonicalGeometryNumber(y) || Math.abs(y) > maximum) {
      assertGeometryNumber(y, `${path}[${index + 1}]`, maximum);
    }
    if (!isCanonicalUnitIntervalNumber(pressure)) {
      assertUnitInterval(pressure, `${path}[${index + 2}]`);
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    if (
      offset !== undefined &&
      (Math.abs(x + offset.x) > maximum || Math.abs(y + offset.y) > maximum)
    ) {
      fail("invalid-range", path, "Translated stroke coordinates exceed the numeric limit.");
    }
  }
  return { minX, minY, maxX, maxY };
}

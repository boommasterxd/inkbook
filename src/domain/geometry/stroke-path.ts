import type { PointV1, StrokeElementV1 } from "../schema/types";
import { lineTo, moveTo } from "./svg-format";
import { MAX_STROKE_POINTS } from "../schema/constants";
import type { PreparedPressureGeometryPort } from "./pressure/prepared-pressure-geometry";
import type { SvgPathPart } from "./svg-path-part";
import { buildPressureOutline } from "./pressure/pressure-outline";
import { simplifyStrokeCenters } from "./stroke-simplification";
import { strokeWorldPoint } from "./stroke-position";

export interface RawStrokeSample extends PointV1 {
  pressure: number;
  time: number;
}

export interface StrokeInputOptions {
  pressureSource: "pen" | "simulated";
  zoom: number;
}

export type StrokePathGeometry = readonly SvgPathPart[];

export interface StrokeCenter extends PointV1 {
  pressure: number;
}

export function smoothStrokeCenters(samples: ArrayLike<number>): StrokeCenter[] {
  assertStrokeSamples(samples);
  const centers: StrokeCenter[] = [];
  const pointCount = samples.length / 3;
  for (let index = 0; index < pointCount; index += 1) {
    centers.push(strokeCenterAt(samples, index, pointCount));
  }
  return centers;
}

export function transformedStrokeCenters(stroke: StrokeElementV1): StrokeCenter[] {
  const smoothed = smoothStrokeCenters(stroke.points);
  if (stroke.rotation === 0 && stroke.offset === undefined) {
    return smoothed;
  }
  return smoothed.map((center) => {
    const { x, y } = strokeWorldPoint(stroke, center);
    return { x, y, pressure: center.pressure };
  });
}

export function buildStrokePathParts(
  stroke: StrokeElementV1,
  pressureGeometry?: PreparedPressureGeometryPort,
): SvgPathPart[] {
  const centers = transformedStrokeCenters(stroke);
  return stroke.style.pressureEnabled
    ? buildPressureOutline(centers, stroke.style.width, pressureGeometry)
    : [
        {
          d: buildCenterline(simplifyStrokeCenters(centers, stroke.style.width, false)),
          paint: "stroke",
        },
      ];
}

export function strokeCenterAt(
  samples: ArrayLike<number>,
  pointIndex: number,
  pointCount: number,
): StrokeCenter {
  const offset = pointIndex * 3;
  if (pointIndex === 0 || pointIndex === pointCount - 1) {
    return { x: samples[offset]!, y: samples[offset + 1]!, pressure: samples[offset + 2]! };
  }
  return {
    x: samples[offset - 3]! * 0.25 + samples[offset]! * 0.5 + samples[offset + 3]! * 0.25,
    y: samples[offset - 2]! * 0.25 + samples[offset + 1]! * 0.5 + samples[offset + 4]! * 0.25,
    pressure: samples[offset + 2]!,
  };
}

/** One live window. An absolute L command depends only on its immutable endpoint. */
export class CenterlineCommands {
  readonly #centers: PointV1[] = [];
  readonly #commands: string[] = [];

  public line(point: PointV1, index: number): string {
    if (point !== this.#centers[index]) {
      this.#centers[index] = point;
      this.#commands[index] = lineTo(point);
    }
    return this.#commands[index]!;
  }

  public memoryUsage(): number {
    let bytes = this.#centers.length * 40;
    for (const command of this.#commands) {
      bytes += command.length * 2;
    }
    return bytes;
  }
}

/** A prepared prefix already ends at the first (shared) center of this window. */
export function buildCenterline(
  centers: readonly PointV1[],
  prefix?: string,
  commands?: CenterlineCommands,
): string {
  const [first] = centers;
  if (first === undefined) {
    throw new RangeError("A centerline requires at least one point.");
  }
  if (centers.length === 1 && prefix === undefined) {
    return `${moveTo(first)}${lineTo(first)}`;
  }
  let path = prefix ?? moveTo(first);
  for (let index = 1; index < centers.length; index += 1) {
    const point = centers[index]!;
    path += commands === undefined ? lineTo(point) : commands.line(point, index - 1);
  }
  return path;
}

function assertStrokeSampleCount(samples: ArrayLike<number>): void {
  if (samples.length < 3 || samples.length % 3 !== 0 || samples.length > MAX_STROKE_POINTS * 3) {
    throw new RangeError(`Stroke samples must contain 1 through ${MAX_STROKE_POINTS} triples.`);
  }
}

function assertStrokeSamples(samples: ArrayLike<number>): void {
  assertStrokeSampleCount(samples);
  for (let index = 0; index < samples.length; index += 1) {
    if (!Number.isFinite(samples[index])) {
      throw new RangeError("Stroke samples must be finite.");
    }
  }
}

import type {
  PreparedPressureGeometryPort,
  PressurePathWindow,
} from "./prepared-pressure-geometry";
import { type PressureBoundaryArc, pressureArcPoint } from "./pressure-joins";
import { type PressureWindow, preparePressureWindows } from "./pressure-window";
import { arcPrefix, canonicalGeometryNumber, moveTo } from "../svg-format";
import type { PointV1 } from "../../schema/types";
import type { PressureOutlinePiece } from "./pressure-outline-piece";

import { pressureShapeBoundary } from "./pressure-union";
export {
  preparePressureWindows,
  pressureWindowMemoryUsage,
  pressureOutlinePieceMemoryUsage,
  type PressureWindow,
} from "./pressure-window";
/** Canonical and live records retain the same exact independently closed unions. */
export function serializePressurePieces(
  pieces: readonly PressureOutlinePiece[],
  pressureGeometry?: PreparedPressureGeometryPort,
): string {
  return serializePressureWindows(preparePressureWindows(pieces, pressureGeometry));
}
/** Cheap transient paint uses the exact union fill of separate capsule contours. */
export function serializePressureCapsules(pieces: readonly PressureOutlinePiece[]): string {
  const paths: string[] = [];
  for (const piece of pieces) {
    appendLoop(paths, pressureShapeBoundary(piece.kind === "dot" ? piece : piece.capsule));
  }
  return paths.join("");
}
export function serializePressureWindows(
  windows: readonly (PressureWindow | PressurePathWindow)[],
): string {
  const commands: string[] = [];
  for (const window of windows) {
    for (const loop of window.loops) {
      appendLoop(commands, loop);
    }
  }
  return commands.join("");
}

function appendLoop(paths: string[], loop: PressureWindow["loops"][number]): void {
  if (loop.length === 0) {
    return;
  }
  const offset = rotationIndex(loop);
  paths.push(moveTo(loop[offset]!.start));
  let relativeLine = false;
  for (let index = 0; index < loop.length; index += 1) {
    const segment = loop[(offset + index) % loop.length]!;
    if (index === loop.length - 1 && segment.kind === "line") {
      continue;
    }
    if (segment.kind === "line") {
      const command = compactCommand(segment.start, segment.end);
      paths.push(relativeLine && command.startsWith("l-") ? command.slice(1) : command);
      relativeLine = command.startsWith("l");
    } else {
      const before = paths.length;
      appendArc(paths, segment);
      relativeLine = relativeLine && paths.length === before;
    }
  }
  paths.push("Z");
}

function rotationIndex(loop: PressureWindow["loops"][number]): number {
  let best = 0;
  let score = -Infinity;
  for (let index = 0; index < loop.length; index += 1) {
    const closing = loop[(index + loop.length - 1) % loop.length]!;
    if (closing.kind !== "line") {
      continue;
    }
    const x = relativeCoordinate(closing.start.x, closing.end.x);
    const y = relativeCoordinate(closing.start.y, closing.end.y);
    const point = loop[index]!.start;
    const absoluteX = canonicalGeometryNumber(point.x);
    const absoluteY = canonicalGeometryNumber(point.y);
    const moveLength =
      1 + numberLength(absoluteX) + numberLength(absoluteY) + Number(absoluteY >= 0);
    const value = 2 + numberLength(x, true) + numberLength(y, true) - moveLength;
    if (value > score) {
      score = value;
      best = index;
    }
  }
  return best;
}

function appendArc(commands: string[], boundary: PressureBoundaryArc): void {
  const count = Math.max(1, Math.ceil(Math.abs(boundary.sweep) / (Math.PI / 2)));
  const sweep = boundary.sweep > 0 ? 1 : 0;
  const absolutePrefix = arcPrefix(boundary.radius, sweep);
  const relativePrefix = arcPrefix(boundary.radius, sweep, 0, true);
  let previous = boundary.start;
  for (let index = 1; index <= count; index += 1) {
    const end = pressureArcPoint(boundary, index / count);
    if (Math.abs(boundary.sweep) > 1e-12) {
      commands.push(compactCommand(previous, end, absolutePrefix, relativePrefix));
    }
    previous = end;
  }
}

function compactCommand(
  start: PointV1,
  end: PointV1,
  absolutePrefix = "L",
  relativePrefix = "l",
): string {
  const line = absolutePrefix === "L";
  const absoluteX = canonicalGeometryNumber(end.x);
  const absoluteY = canonicalGeometryNumber(end.y);
  const x = canonicalGeometryNumber(absoluteX - canonicalGeometryNumber(start.x));
  const y = canonicalGeometryNumber(absoluteY - canonicalGeometryNumber(start.y));
  const absoluteLength =
    absolutePrefix.length +
    Number(!line && absoluteX >= 0) +
    numberLength(absoluteX) +
    Number(absoluteY >= 0) +
    numberLength(absoluteY);
  if (bounded(x, y)) {
    const xText = numberText(x);
    const yText = numberText(y);
    const separatorText = relativeSeparator(x, y);
    const relativeLength =
      relativePrefix.length +
      Number(!line && x >= 0) +
      xText.length +
      separatorText.length +
      yText.length;
    const length = Math.min(relativeLength, absoluteLength);
    if (line) {
      if (x === 0 && 1 + yText.length < length) {
        return `v${yText}`;
      }
      if (y === 0 && 1 + xText.length < length) {
        return `h${xText}`;
      }
    }
    if (relativeLength < absoluteLength) {
      return `${relativePrefix}${line || x < 0 ? "" : " "}${xText}${separatorText}${yText}`;
    }
  }
  return `${absolutePrefix}${line || absoluteX < 0 ? "" : " "}${String(absoluteX)}${absoluteY < 0 ? "" : " "}${String(absoluteY)}`;
}
/** A sign or a second decimal point unambiguously starts the next coordinate. */
function relativeSeparator(x: number, y: number): string {
  return y < 0 || (!Number.isInteger(x) && y > 0 && y < 1) ? "" : " ";
}

function relativeCoordinate(start: number, end: number): number {
  return canonicalGeometryNumber(canonicalGeometryNumber(end) - canonicalGeometryNumber(start));
}
// The only fractional suffixes possible after canonical rounding. These
// immutable strings also give the price of an unused coordinate directly.
const FRACTIONS = Object.freeze(
  Array.from({ length: 1000 }, (_, index) => String(index / 1000).slice(1)),
);

function wholeDigits(absolute: number): number {
  if (absolute < 100) {
    return absolute < 10 ? 1 : 2;
  }
  if (absolute < 10_000) {
    return absolute < 1000 ? 3 : 4;
  }
  return absolute < 100_000 ? 5 : Number(absolute >= 1_000_000) + 6;
}

/** Canonical geometry is rounded to thousandths. Price unused coordinates without formatting them. */
function numberLength(value: number, compact = false): number {
  const absolute = Math.abs(value);
  if (absolute > 2_000_000) {
    return String(value).length;
  }
  const sign = Number(value < 0);
  const digits = compact && absolute < 1 && absolute !== 0 ? 0 : wholeDigits(absolute);
  const fraction = Math.round(absolute * 1000) % 1000;
  return sign + digits + FRACTIONS[fraction]!.length;
}
/** Relative coordinates here are bounded, rounded, and omit a leading zero. */
function numberText(value: number): string {
  const absolute = Math.abs(value);
  const whole = absolute < 1 && absolute !== 0 ? "" : String(Math.trunc(absolute));
  return (value < 0 ? "-" : "") + whole + FRACTIONS[Math.round(absolute * 1000) % 1000]!;
}
function bounded(x: number, y: number): boolean {
  return Math.abs(x) <= 1_000_000 && Math.abs(y) <= 1_000_000;
}

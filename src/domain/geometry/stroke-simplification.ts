import type { PointV1 } from "../schema/types";

interface Center extends PointV1 {
  readonly pressure: number;
}

/** Fixed windows bound work and let live input finalize the same canonical samples. */
export const STROKE_SIMPLIFICATION_WINDOW = 64;
const PRESSURE_NEIGHBORS = 3;

/** Reuse only intervals whose centers and filtered endpoints cannot change at the live tip. */
export class StrokeWindowCache {
  public readonly filtered: Center[] = [];
  public splits: Int8Array | undefined;
  public stable = 0;

  public retain(unchanged: number, pressureEnabled: boolean): void {
    const stable = Math.max(0, unchanged - (pressureEnabled ? PRESSURE_NEIGHBORS : 0));
    if (stable < this.stable) {
      this.splits?.fill(0);
    }
    this.stable = stable;
    this.filtered.length = Math.min(this.filtered.length, stable);
    if (stable >= 3) {
      this.splits ??= new Int8Array(
        (STROKE_SIMPLIFICATION_WINDOW * (STROKE_SIMPLIFICATION_WINDOW + 1)) / 2,
      );
    }
  }

  public memoryUsage(): number {
    return (this.splits?.byteLength ?? 0) + this.filtered.length * 32;
  }
}

/** Preserve endpoints and bound combined center displacement and radius error. */
export function simplifyStrokeCenters(
  centers: readonly Center[],
  width: number,
  pressureEnabled: boolean,
  cache?: StrokeWindowCache,
): Center[] {
  if (centers.length <= 2) {
    return centers.slice();
  }
  const result: Center[] = [centers[0]!];
  // Bound center plus radius displacement to one thirty-second of the nominal width.
  const tolerance = Math.min(pressureEnabled ? 0.125 : 1, width / 32);
  for (let start = 0; start < centers.length - 1; start += STROKE_SIMPLIFICATION_WINDOW) {
    const end = Math.min(centers.length - 1, start + STROKE_SIMPLIFICATION_WINDOW);
    appendWindow(result, centers, {
      start,
      end,
      tolerance,
      pressureScale: pressureEnabled ? width * 0.325 : 0,
      cache: start === 0 ? cache : undefined,
    });
  }
  return result;
}

interface Window {
  start: number;
  end: number;
  tolerance: number;
  pressureScale: number;
  cache: StrokeWindowCache | undefined;
}

function appendWindow(result: Center[], centers: readonly Center[], window: Window): void {
  const filtered = window.pressureScale === 0 ? centers : filterPressures(centers, window);
  const offset = filtered === centers ? 0 : window.start;
  // Resolve the left interval first. Its last point starts the deferred right
  // interval, so every retained center is emitted once, in stroke order.
  const pending: number[] = [];
  let { start, end } = window;
  while (start < window.end) {
    const last = filtered[end - offset]!;
    const selected = selectSplit(centers, window, start, end, filtered[start - offset]!, last);
    if (selected >= 0) {
      pending.push(end);
      end = selected;
    } else {
      result.push(last);
      start = end;
      end = pending.pop() ?? window.end;
    }
  }
}

function selectSplit(
  centers: readonly Center[],
  window: Window,
  start: number,
  end: number,
  first: Center,
  last: Center,
): number {
  if (end === start + 1) {
    return -1;
  }
  // Triangular storage for 0 <= start < end <= 64. Zero is unknown, -1 means no split.
  const { cache } = window;
  const splits = cache && end < cache.stable ? cache.splits : undefined;
  const slot = (end * (end - 1)) / 2 + start;
  const known = splits?.[slot] ?? 0;
  if (known !== 0) {
    return known;
  }
  let maximum = window.tolerance;
  let selected = -1;
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const dp = last.pressure - first.pressure;
  const squared = dx * dx + dy * dy;
  for (let index = start + 1; index < end; index += 1) {
    const point = centers[index]!;
    const x = point.x - first.x;
    const y = point.y - first.y;
    const t = squared === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / squared));
    const offsetX = x - t * dx;
    const offsetY = y - t * dy;
    const radius = Math.abs(point.pressure - first.pressure - t * dp) * window.pressureScale;
    // 1.5 exceeds sqrt(2). Only skip the norm when even this upper bound loses.
    if (Math.max(Math.abs(offsetX), Math.abs(offsetY)) * 1.5 + radius < maximum) {
      continue;
    }
    const error = Math.hypot(offsetX, offsetY) + radius;
    if (error > maximum) {
      maximum = error;
      selected = index;
    }
  }
  if (splits) {
    splits[slot] = selected;
  }
  return selected;
}

function filterPressures(centers: readonly Center[], window: Window): Center[] {
  const result = window.cache?.filtered ?? [];
  for (let index = window.start + result.length; index <= window.end; index += 1) {
    const center = centers[index]!;
    if (index === window.start || index === window.end) {
      result.push(center);
      continue;
    }
    const previous = centers[index - 1]!.pressure;
    const next = centers[index + 1]!.pressure;
    const significant =
      (center.pressure - previous) * (center.pressure - next) > 0 &&
      Math.min(Math.abs(center.pressure - previous), Math.abs(center.pressure - next)) *
        window.pressureScale >
        window.tolerance;
    if (significant) {
      result.push(center);
      continue;
    }
    let sum = 0;
    let count = 0;
    for (
      let sample = Math.max(window.start, index - PRESSURE_NEIGHBORS);
      sample <= Math.min(window.end, index + PRESSURE_NEIGHBORS);
      sample += 1
    ) {
      sum += centers[sample]!.pressure;
      count += 1;
    }
    const limit = window.tolerance / window.pressureScale;
    result.push({
      ...center,
      pressure: Math.max(center.pressure - limit, Math.min(center.pressure + limit, sum / count)),
    });
  }
  return result;
}

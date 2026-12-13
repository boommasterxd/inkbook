import type { PointV1 } from "../schema/types";
import { pointDistance } from "../geometry/primitives";

export function fitRetracedWings(
  points: readonly PointV1[],
  template: readonly [PointV1, PointV1, PointV1],
  tolerance: number,
): [PointV1, PointV1, PointV1] | null {
  const [upper, tip, lower] = template;
  const tipIndex = points.indexOf(tip);
  const upperFirst = points.indexOf(upper) < points.indexOf(lower);
  const first = fitWingRay(
    points.slice(0, tipIndex + 1),
    tip,
    upperFirst ? upper : lower,
    tolerance,
  );
  const last = fitWingRay(points.slice(tipIndex), tip, upperFirst ? lower : upper, tolerance);
  if (first === null || last === null) {
    return null;
  }
  return upperFirst ? [first, tip, last] : [last, tip, first];
}

/** Intersect exact distance constraints rather than fitting RMS and relaxing maximum error. */
function fitWingRay(
  points: readonly PointV1[],
  tip: PointV1,
  endpoint: PointV1,
  tolerance: number,
): PointV1 | null {
  const initial = Math.atan2(endpoint.y - tip.y, endpoint.x - tip.x);
  const initialX = Math.cos(initial);
  const initialY = Math.sin(initial);
  let minimum = -Infinity;
  let maximum = Infinity;
  for (const point of points) {
    const x = point.x - tip.x;
    const y = point.y - tip.y;
    const radius = Math.hypot(x, y);
    if (radius <= tolerance) {
      continue;
    }
    const angle = Math.atan2(y * initialX - x * initialY, x * initialX + y * initialY);
    const allowance = Math.asin(tolerance / radius);
    minimum = Math.max(minimum, angle - allowance);
    maximum = Math.min(maximum, angle + allowance);
    if (minimum > maximum) {
      return null;
    }
  }
  const angle = initial + (minimum + maximum) / 2;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let length = 0;
  for (const point of points) {
    length = Math.max(length, (point.x - tip.x) * dx + (point.y - tip.y) * dy);
  }
  return { x: tip.x + length * dx, y: tip.y + length * dy };
}

export function retracedArrowTemplate(
  points: readonly PointV1[],
  zoom: number,
): [PointV1, PointV1, PointV1] | null {
  let upperIndex = 0;
  let lowerIndex = 0;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index]!.y > points[upperIndex]!.y) {
      upperIndex = index;
    }
    if (points[index]!.y < points[lowerIndex]!.y) {
      lowerIndex = index;
    }
  }
  const firstWing = Math.min(upperIndex, lowerIndex);
  const lastWing = Math.max(upperIndex, lowerIndex);
  if (firstWing === 0 || lastWing - firstWing < 2) {
    return null;
  }
  let tipIndex = firstWing;
  for (let index = firstWing + 1; index < lastWing; index += 1) {
    if (points[index]!.x > points[tipIndex]!.x) {
      tipIndex = index;
    }
  }
  if (tipIndex === firstWing) {
    return null;
  }
  const upper = points[upperIndex]!;
  const lower = points[lowerIndex]!;
  const tip = points[tipIndex]!;
  const up = { x: upper.x - tip.x, y: upper.y - tip.y };
  const down = { x: lower.x - tip.x, y: lower.y - tip.y };
  if (!supportsRetracedWings(up, down, zoom)) {
    return null;
  }
  const depth = Math.max(-up.x, -down.x);
  const scale = Math.max(depth, upper.y - lower.y);
  if (tip.x < 0 || pointDistance(points[0]!, tip) > scale * 0.3) {
    return null;
  }
  if (pointDistance(points[0]!, points[points.length - 1]!) <= Math.max(1.5 / zoom, depth * 0.14)) {
    return null;
  }
  if (
    pointDistance(points[points.length - 1]!, points[lastWing]!) > Math.max(3 / zoom, scale * 0.15)
  ) {
    return null;
  }
  return [upper, tip, lower];
}

function supportsRetracedWings(up: PointV1, down: PointV1, zoom: number): boolean {
  const upLength = Math.hypot(up.x, up.y);
  const downLength = Math.hypot(down.x, down.y);
  const depth = Math.max(-up.x, -down.x);
  if (
    depth * zoom < 2.5 ||
    up.y <= depth * 0.15 ||
    down.y >= -depth * 0.15 ||
    Math.min(upLength, downLength) < Math.max(upLength, downLength) * 0.6 ||
    up.x > -upLength * 0.15 ||
    down.x > -downLength * 0.15
  ) {
    return false;
  }
  const axisX = -up.x / upLength - down.x / downLength;
  const axisY = -up.y / upLength - down.y / downLength;
  const cosine = (up.x * down.x + up.y * down.y) / (upLength * downLength);
  return (
    axisX / Math.hypot(axisX, axisY) >= Math.cos(Math.PI / 6) &&
    cosine >= Math.cos((Math.PI * 2) / 3) &&
    cosine <= Math.cos(Math.PI / 6)
  );
}

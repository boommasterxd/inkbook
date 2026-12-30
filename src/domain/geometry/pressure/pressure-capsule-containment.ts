import type { PressureCapsule, PressureNib } from "./pressure-joins";
import type { PointV1 } from "../../schema/types";

export function pressureCapsuleContains(
  capsule: PressureCapsule,
  point: PointV1,
  includeBoundary = true,
): boolean {
  if (inNib(capsule.start, point, includeBoundary) || inNib(capsule.end, point, includeBoundary)) {
    return true;
  }
  const { left, right } = capsule;
  return (
    insideEdge(left.start, left.end, point, includeBoundary) &&
    insideEdge(left.end, right.end, point, includeBoundary) &&
    insideEdge(right.end, right.start, point, includeBoundary) &&
    insideEdge(right.start, left.start, point, includeBoundary)
  );
}

function inNib(nib: PressureNib, point: PointV1, includeBoundary: boolean): boolean {
  const dx = point.x - nib.center.x;
  const dy = point.y - nib.center.y;
  const distanceSquared = dx * dx + dy * dy;
  const radiusSquared = nib.radius * nib.radius;
  return includeBoundary ? distanceSquared <= radiusSquared : distanceSquared < radiusSquared;
}

function insideEdge(
  start: PointV1,
  end: PointV1,
  point: PointV1,
  includeBoundary: boolean,
): boolean {
  const cross = (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  return includeBoundary ? cross <= 0 : cross < 0;
}

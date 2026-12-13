import type { SelectionSnapFeatures } from "../../../../editor/selection/public";
import type { SnappingSettingsV1 } from "../../../../domain/settings/types";

const DEFAULT_SNAPPING: Readonly<SnappingSettingsV1> = Object.freeze({
  angles: true,
  bends: true,
  connections: true,
  enabled: true,
  structures: true,
});

export function activeSnapFeatures(
  settings?: SnappingSettingsV1,
  inverted = false,
  toolEnabled = true,
): SelectionSnapFeatures {
  const current = settings ?? DEFAULT_SNAPPING;
  const configured = current.enabled && toolEnabled;
  const enabled = inverted ? !configured : configured;
  return {
    angles: enabled && current.angles,
    bends: enabled && current.bends,
    connections: enabled && current.connections,
    structures: enabled && current.structures,
  };
}

interface SnappingPointerOverride {
  readonly pointerId: number;
  readonly inverted: boolean;
}

export function resolveSnappingPointerOverride(
  current: SnappingPointerOverride | undefined,
  pointerId: number,
  inverted: boolean | null,
): SnappingPointerOverride | undefined {
  if (inverted === null) {
    return current?.pointerId === pointerId ? undefined : current;
  }
  return current === undefined || current.pointerId === pointerId
    ? { pointerId, inverted }
    : current;
}

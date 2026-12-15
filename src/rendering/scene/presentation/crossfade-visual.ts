import type { CrossfadeMotion, MotionEntry } from "./scene-motion-types";
import { type MotionVisual, writeMotionVisual } from "./motion-visual";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { SceneContentRenderer } from "../content-renderer";
import type { SceneStoreDelta } from "../types";

interface CrossfadeTarget {
  readonly id: number;
  readonly element: InkElementV1;
  readonly content: Pick<SceneContentRenderer, "hasMounted" | "setElementMotion">;
}

export function crossfadeRetarget(
  change: SceneStoreDelta["affected"][number],
  current: MotionEntry | undefined,
  enabled: boolean,
): { readonly element: InkElementV1; readonly entry: CrossfadeMotion } | undefined {
  if (
    !enabled ||
    current?.kind !== "crossfade" ||
    change.before == null ||
    change.after == null ||
    !change.domains.includes("paint") ||
    change.domains.includes("geometry")
  ) {
    return undefined;
  }
  return { element: change.before, entry: current };
}

/** Prepare one complete replacement, keeping the previous entry owned until admission succeeds. */
export function createCrossfadeMotion(
  { id, element, content }: CrossfadeTarget,
  createVisual: (element: InkElementV1, retaining: boolean) => MotionVisual | undefined,
  previous?: CrossfadeMotion,
): CrossfadeMotion | undefined {
  if (!content.hasMounted(element.id)) {
    return undefined;
  }
  if (previous?.progress === 0) {
    return { ...previous, id, startTime: undefined };
  }
  const current = createVisual(element, previous !== undefined);
  if (current === undefined || current.nodes.length === 0) {
    return undefined;
  }
  const visual = previous === undefined ? current : retargetCrossfadeVisual(previous, current);
  const entry: CrossfadeMotion = {
    id,
    ids: [element.id],
    kind: "crossfade",
    progress: 0,
    startTime: undefined,
    visual,
  };
  content.setElementMotion(entry.ids, 0);
  return entry;
}

/** Transfer the painted composite without rebuilding its retained geometry or nesting groups. */
function retargetCrossfadeVisual(previous: CrossfadeMotion, current: MotionVisual): MotionVisual {
  const retained = previous.visual;
  for (const target of retained.targets) {
    target.opacity = target.renderedOpacity;
  }
  writeMotionVisual(current, previous.progress, 1);
  for (const target of current.targets) {
    target.opacity = target.renderedOpacity;
  }
  return {
    bytes: retained.bytes + current.bytes,
    nodes: [...current.nodes, ...retained.nodes],
    releases: [...(current.releases ?? []), ...(retained.releases ?? [])],
    targets: [...current.targets, ...retained.targets],
  };
}

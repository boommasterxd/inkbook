import type { MountSlice, MountYieldReason } from "./mount-slice";
import type {
  PendingReconciliation,
  SceneVisibilityReconcilerOptions,
} from "./reconciliation-state";
import { RENDER_BANDS, type RenderBand } from "../../../domain/commands/render-bands";
import {
  SceneEntrantPriority,
  type SceneVisibilityPriority,
} from "../visibility/scene-entrant-priority";
import type { VisibilityDelta, VisibilityResult } from "../visibility/visibility-state";
import type { MountedSceneElement } from "../content/mounted-element";
import type { PendingMutationRun } from "./visibility-publication";
import type { PreviewTransform } from "./scene-mount-preparation";
import type { SceneElementRecord } from "../types";
import { VisibleMountOrder } from "./visible-mount-order";
import { collectPendingVisibilityExits } from "./visibility-reconciliation-commit";
import { stageVisibilityDelta } from "./visibility-delta-reconciliation";

/** Only an existing membership delta carries a reusable retained SVG order proof. */
export function canRetargetVisibilityDelta(
  pending: PendingReconciliation | undefined,
  progressive: boolean,
  cancelled: boolean,
  options: SceneVisibilityReconcilerOptions,
  delta: VisibilityDelta | undefined,
): boolean {
  return (
    progressive &&
    (pending === undefined || (pending.delta !== undefined && pending.delta.order === undefined)) &&
    !cancelled &&
    RENDER_BANDS.every((band) => options.orderDirty[band].size === 0) &&
    delta !== undefined
  );
}

export function createProgressiveVisibilityDelta(
  visibility: VisibilityResult,
  delta: VisibilityDelta | undefined,
  options: SceneVisibilityReconcilerOptions,
  priority: SceneVisibilityPriority | undefined,
  epoch: number,
  previous?: PendingReconciliation["delta"],
): NonNullable<PendingReconciliation["delta"]> {
  const retained = previous?.priority;
  if (retained !== undefined && delta !== undefined) {
    retained.retarget(delta.entered, delta.exited, priority);
  }
  return {
    phase: "warm",
    ids: [],
    index: 0,
    deferred: [],
    successors: {},
    search: undefined,
    priority:
      retained ??
      new SceneEntrantPriority(
        delta === undefined ? entrantIds(visibility) : [...delta.entered].values(),
        options.store,
        {
          has: (id) => {
            const mounted = options.mounted.get(id);
            const visible = options.visibility.contains(id);
            if (mounted !== undefined && visible) {
              options.onRetain?.(mounted);
            }
            return mounted !== undefined || !visible;
          },
        },
        options.instrumentation,
        priority,
      ),
    ...(delta === undefined
      ? {
          order: new VisibleMountOrder(visibility, options.mounted, options.instrumentation, epoch),
        }
      : {}),
  };
}

function* entrantIds(visibility: VisibilityResult): Generator<string> {
  for (const band of RENDER_BANDS) {
    const visible = visibility[band];
    for (let index = 0; index < visible.count; index += 1) {
      const id = visible.ids[index];
      if (id !== undefined) {
        yield id;
      }
    }
  }
}

export function stageVisibilityBands(
  pending: PendingReconciliation,
  deadline: number,
  now: () => number,
  options: {
    readonly finish: () => void;
    readonly entry: (id: string | undefined) => MountYieldReason | undefined;
    readonly publish?: () => void;
  },
): MountYieldReason | undefined {
  let visited = 0;
  while (true) {
    const visible = pending.visibility[pending.cursor.band];
    while (pending.cursor.index >= 0) {
      if (visited > 0 && now() >= deadline) {
        return "deadline";
      }
      visited += 1;
      const id = visible.ids[pending.cursor.index--];
      const reason = options.entry(id);
      if (reason !== undefined) {
        pending.cursor.index += 1;
        return reason;
      }
      options.publish?.();
    }
    options.finish();
    if (pending.cursor.band === "content") {
      return undefined;
    }
    pending.cursor.band = RENDER_BANDS[RENDER_BANDS.indexOf(pending.cursor.band) + 1]!;
    pending.cursor.index = pending.visibility[pending.cursor.band].count - 1;
    pending.cursor.successor = undefined;
  }
}

interface VisibilityStagingOptions extends SceneVisibilityReconcilerOptions {
  readonly pendingId: () => string | undefined;
  readonly waiting: () => boolean;
  readonly promoted: () => MountYieldReason | undefined;
  readonly publish: () => void;
  readonly bands: () => MountYieldReason | undefined;
  readonly stage: (
    record: SceneElementRecord,
    allowLocal: boolean,
  ) => MountedSceneElement | undefined;
  readonly run: (
    band: RenderBand,
    successor: MountedSceneElement | undefined,
  ) => PendingMutationRun;
  readonly exit: (id: string) => void;
}

/** New target entrants receive the shared budget before old exit bookkeeping. */
export function stageVisibilitySlice(
  pending: PendingReconciliation,
  slice: MountSlice,
  previews: ReadonlyMap<string, PreviewTransform>,
  options: VisibilityStagingOptions,
): MountYieldReason | undefined {
  const order = pending.delta?.order;
  const building = order?.build(slice);
  if (building !== undefined) {
    return building;
  }
  if (order?.requiresOrderReview) {
    delete pending.delta;
  }
  let reason = options.promoted();
  if (reason === undefined) {
    reason = slice.blockingReason();
  }
  reason ??=
    pending.delta === undefined
      ? options.bands()
      : stageVisibilityDelta(pending, slice, previews, {
          ...options,
          prepareDeferred: () => {
            const id = options.pendingId();
            if (id === undefined || options.mounted.has(id) || !options.visibility.contains(id)) {
              return undefined;
            }
            const record = options.store.get(id);
            return record !== undefined && options.stage(record, true) !== undefined
              ? record.id
              : undefined;
          },
          stage: (_pending, record) => options.stage(record, false),
        });
  if (reason !== undefined || !pending.scanExits) {
    return reason;
  }
  // An atomic target visits each visible ID once. If that pass accounted for
  // every attached entry, a second scan could only enqueue unchanged roots.
  if (!pending.progressive && pending.retainedCount === options.mounted.size) {
    pending.exitScanComplete = true;
    return undefined;
  }
  return collectPendingVisibilityExits(pending, slice, options.instrumentation, options.exit);
}

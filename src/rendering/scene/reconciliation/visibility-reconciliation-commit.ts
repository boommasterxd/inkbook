import type { MountSlice, MountYieldReason, ScenePublicationBudget } from "./mount-slice";
import type { MutableSceneInstrumentation, SceneStorePort } from "../types";
import type {
  PendingReconciliation,
  ReconciliationResult,
  SceneVisibilityReconcilerOptions,
} from "./reconciliation-state";
import { publishVisibilityRuns, removeVisibilityExits } from "./visibility-publication";
import type { DeferredVisibilityExits } from "./deferred-visibility-exits";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { MountedSceneElement } from "../content/mounted-element";
import type { PreviewTransform } from "./scene-mount-preparation";
import type { RenderBand } from "../../../domain/commands/render-bands";
import { SETTLED_REMOVALS_PER_FRAME } from "../constants";
import type { SceneDom } from "../scene-dom";
import type { SceneVisibilityPriority } from "../visibility/scene-entrant-priority";
import { VisibilityExitReadiness } from "./visibility-exit-readiness";
import { firstPath } from "../content/mounted-element";
import { orderDeltaPublication } from "./visibility-delta-reconciliation";
import { prepareVisibilityExitOrder } from "./visibility-exit-order";

/** Shares existing frame admission; native list sorting is one bounded indivisible step. */
export function removeOrderedVisibilityExits(
  pending: PendingReconciliation,
  options: Parameters<typeof removeVisibilityExits>[1],
  frame: Parameters<typeof removeVisibilityExits>[2],
): boolean {
  if (
    !pending.exitOrderPrepared &&
    pending.exitScanComplete &&
    pending.exitIds.length - pending.exitIndex > 1 &&
    frame.now() >= frame.deadline
  ) {
    return false;
  }
  const prepared = prepareVisibilityExitOrder(pending, options);
  if (prepared && frame.now() >= frame.deadline) {
    return false;
  }
  if (pending.exitOrderPrepared && options.exitReadyAt !== undefined) {
    pending.exitReadiness ??= new VisibilityExitReadiness(
      pending,
      options.mounted,
      options.exitReadyAt,
      options.instrumentation,
    );
  }
  return removeVisibilityExits(pending, options, frame);
}

export function hasPendingVisibilityCleanup(pending: PendingReconciliation): boolean {
  return (
    pending.published || !pending.exitScanComplete || pending.exitIndex < pending.exitIds.length
  );
}

/** Records completion so remote waits park only after real exit bookkeeping has finished. */
export function collectPendingVisibilityExits(
  pending: PendingReconciliation,
  slice: MountSlice,
  instrumentation: MutableSceneInstrumentation,
  add: (id: string) => void,
): MountYieldReason | undefined {
  while (!pending.exitScanComplete) {
    const reason = slice.blockingReason();
    if (reason !== undefined) {
      return reason;
    }
    const next = pending.exits.next();
    if (next.done) {
      pending.exitScanComplete = true;
      break;
    }
    instrumentation.visibilityReconcileVisits += 1;
    add(next.value[0]);
    slice.record();
  }
  return undefined;
}

/** Alternates old mount cleanup with entrants after the first new publication. */
export function prepareVisibilityCleanup(
  pending: PendingReconciliation,
  slice: MountSlice,
  cleanup: {
    readonly collect: () => MountYieldReason | undefined;
    readonly remove: () => void;
    readonly remainingRemovals?: () => number;
  },
): MountYieldReason | undefined {
  if (!pending.cleanupFirst) {
    return undefined;
  }
  const initialBlock = slice.blockingReason();
  if (initialBlock !== undefined) {
    return initialBlock;
  }
  pending.cleanupFirst = false;
  const remove = () => {
    const previousIndex = pending.exitIndex;
    const previousSpan = pending.exitIds.length - previousIndex;
    const previousOrderPrepared = pending.exitOrderPrepared;
    const previousReadiness = pending.exitReadiness?.revision;
    const previousRemovals = cleanup.remainingRemovals?.();
    cleanup.remove();
    if (
      pending.exitIndex !== previousIndex ||
      previousReadiness !== pending.exitReadiness?.revision ||
      previousRemovals !== cleanup.remainingRemovals?.() ||
      (!previousOrderPrepared && pending.exitOrderPrepared && previousSpan > 1)
    ) {
      slice.record();
    }
  };
  const hasCollectedExits = pending.exitIndex < pending.exitIds.length;
  if (hasCollectedExits) {
    remove();
    const blocked = slice.blockingReason();
    if (blocked !== undefined) {
      return blocked;
    }
  }
  const blocked = cleanup.collect() ?? slice.blockingReason();
  if (blocked !== undefined) {
    return blocked;
  }
  if (!hasCollectedExits && pending.exitIndex < pending.exitIds.length) {
    remove();
  }
  return slice.blockingReason();
}

/** Publishes a target slice before using any remaining budget for obsolete mounts. */
export function publishPendingVisibility(
  pending: PendingReconciliation,
  newlyMountedIds: readonly string[],
  cleanup: {
    readonly collect: () => void;
    readonly remove: () => void;
    readonly canWork: () => boolean;
    readonly waitingForPreparation: boolean;
  },
): ReconciliationResult {
  if (pending.scanExits && newlyMountedIds.length > 0 && cleanup.canWork()) {
    cleanup.collect();
  }
  if (
    pending.delta !== undefined &&
    pending.exitIndex < pending.exitIds.length &&
    cleanup.canWork()
  ) {
    cleanup.remove();
  }
  const committedVisibility = pending.targetPublished ? undefined : pending.visibility;
  pending.targetPublished ||= newlyMountedIds.length > 0;
  pending.cleanupFirst ||=
    hasPendingVisibilityCleanup(pending) &&
    (newlyMountedIds.length > 0 ||
      (cleanup.waitingForPreparation && hasPendingVisibilityCleanup(pending)));
  return {
    ...(newlyMountedIds.length === 0 || committedVisibility === undefined
      ? {}
      : { committedVisibility }),
    newlyMountedIds,
    pending: true,
  };
}

interface CommitOptions {
  readonly dom: SceneDom;
  readonly instrumentation: MutableSceneInstrumentation;
  readonly mounted: Map<string, MountedSceneElement>;
  readonly orderDirty: Record<RenderBand, Set<string>>;
  readonly store: SceneStorePort;
}

/** A whole flat band with one displaced end root needs exactly one native move. */
function publishSingleShift(
  pending: PendingReconciliation,
  options: CommitOptions,
  epoch: number,
): boolean {
  const [run] = pending.runs;
  if (pending.runCount !== 1 || run === undefined || run.count < 2 || run.successor !== undefined) {
    return false;
  }
  const parent = options.dom.group(run.band);
  if (parent.childElementCount !== run.count || pending.visibility[run.band].count !== run.count) {
    return false;
  }
  const first = run.entries[run.count - 1]!;
  const last = run.entries[0]!;
  if (
    first.committedOrderEpoch !== epoch ||
    first.committedRank <= last.committedRank ||
    firstPath(first).parentNode !== parent
  ) {
    return false;
  }
  if (run.orderBreak === 1) {
    parent.appendChild(firstPath(last));
  } else if (run.orderBreak === run.count - 1) {
    parent.insertBefore(firstPath(first), firstPath(run.entries[run.count - 2]!));
  } else {
    return false;
  }
  options.instrumentation.domReorders += 1;
  options.instrumentation.domFragmentRuns += 1;
  return true;
}

/** Finalizes publication and advances the retained-order proof only after a full scan. */
export function commitVisibilityReconciliation(
  pending: PendingReconciliation,
  options: CommitOptions,
  epoch: number,
  output: string[],
): number {
  orderDeltaPublication(pending);
  publishVisibilityRuns({
    runs: pending.runs,
    count: pending.runCount,
    options,
    epoch,
    atomicPreserveRetainedOrder: pending.progressive
      ? undefined
      : pending.retainedOrderPreserved || publishSingleShift(pending, options, epoch),
    output,
  });
  // Stable runs keep their existing proof. A changed physical order makes the next
  // run verify its retained anchors against the DOM once instead of visiting all IDs now.
  if (pending.delta === undefined && !pending.retainedOrderPreserved) {
    epoch += 1;
  }
  options.orderDirty.image.clear();
  options.orderDirty.content.clear();
  options.orderDirty.highlight.clear();
  pending.order.release();
  return epoch;
}

export function completedVisibilityReconciliation(
  pending: PendingReconciliation,
  epoch: number,
  newlyMountedIds: readonly string[],
): ReconciliationResult {
  return {
    committedVisibility: pending.visibility,
    ...(pending.delta === undefined ? { orderProofEpoch: epoch } : {}),
    newlyMountedIds,
    pending: false,
  };
}

export function createVisibilityExitRemover(
  pending: PendingReconciliation,
  options: SceneVisibilityReconcilerOptions,
  context: {
    readonly deadline: number;
    readonly now: () => number;
    readonly previewTransforms: ReadonlyMap<string, PreviewTransform>;
    readonly previewElements: ReadonlyMap<string, InkElementV1>;
    readonly publication: ScenePublicationBudget;
    readonly priority: SceneVisibilityPriority | undefined;
    readonly deferredExits: DeferredVisibilityExits;
  },
): () => boolean {
  const { deadline, now, previewTransforms, previewElements, publication, deferredExits } = context;
  // A zoom has no translation direction. Keep its recently visible roots
  // available for a follow-up pan or a reversal at the normal removal rate.
  const direction = context.priority?.direction;
  if (
    pending.published &&
    pending.progressive &&
    publication.allowSettledCleanup &&
    direction !== undefined &&
    (direction.x !== 0 || direction.y !== 0)
  ) {
    publication.remainingRemovals ??= SETTLED_REMOVALS_PER_FRAME;
  }
  const isExit = (id: string) =>
    !options.isPinned?.(id) &&
    !options.visibility.contains(id) &&
    previewTransforms.get(id)?.transform == null &&
    !previewElements.has(id);
  return () =>
    removeOrderedVisibilityExits(pending, options, {
      deadline,
      now,
      isExit,
      publication,
      onSkipped: (id) =>
        deferredExits.skipped(id, options.visibility.contains(id), options.mounted.has(id)),
      onRemoved: (id) => deferredExits.removed(id),
    });
}

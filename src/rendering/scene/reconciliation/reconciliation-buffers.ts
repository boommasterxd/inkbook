import type {
  PendingReconciliation,
  ReconciliationCursor,
  SceneVisibilityReconcilerOptions,
} from "./reconciliation-state";
import type { MountedSceneElement } from "../content/mounted-element";
import type { MutableSceneInstrumentation } from "../types";
import type { PendingMutationRun } from "./visibility-publication";
import { RENDER_BANDS } from "../../../domain/commands/render-bands";
import type { VisibilityResult } from "../visibility/visibility-types";
import { firstPath } from "../content/mounted-element";
import { growVisibilityCapacity } from "../visibility/visibility-markers";

export function reconciliationMemoryUsage(
  pending: PendingReconciliation | undefined,
  retained: {
    readonly deferredExits: number;
    readonly preparationBytes: number;
  },
): number {
  const retainedBytes = retained.preparationBytes + retained.deferredExits * 8;
  if (pending === undefined) {
    return retainedBytes;
  }
  return (
    retainedBytes +
    (pending.delta?.priority?.memoryUsage() ?? 0) +
    (pending.delta?.order?.memoryUsage() ?? 0) +
    (pending.delta?.publishedOrder?.memoryUsage() ?? 0) +
    (pending.delta?.publicationPositions?.size ?? 0) * 32 +
    (pending.exitReadiness?.memoryUsage() ?? 0) +
    pending.order.memoryUsage()
  );
}

export function finishReconciliationRun(pending: PendingReconciliation): void {
  const { run } = pending.cursor;
  if (run === undefined) {
    return;
  }
  pending.cursor.successor = run.entries[run.count - 1] ?? pending.cursor.successor;
  pending.runCount += 1;
  pending.cursor.run = undefined;
}

export function recordReconciliationGrowth(
  current: number,
  required: number,
  instrumentation: MutableSceneInstrumentation,
): number {
  return growVisibilityCapacity(required, current, instrumentation);
}

export function prepareReconciliationRun(
  pending: PendingReconciliation | undefined,
  cursor: Pick<ReconciliationCursor, "band" | "successor">,
  instrumentation: MutableSceneInstrumentation,
): PendingMutationRun {
  if (pending === undefined) {
    throw new Error("Cannot stage a visibility run without pending work.");
  }
  let run = pending.runs[pending.runCount];
  if (run === undefined) {
    run = {
      band: cursor.band,
      capacity: 0,
      count: 0,
      entrants: [],
      entries: [],
      preserveRetainedOrder: pending.retainedOrderPreserved,
      successor: cursor.successor,
    };
    pending.runs[pending.runCount] = run;
    instrumentation.collectionAllocations += 1;
  } else {
    run.band = cursor.band;
    run.count = 0;
    run.preserveRetainedOrder = pending.retainedOrderPreserved;
    run.successor = cursor.successor;
  }
  return run;
}

/** Any partial mount needs the retained-order repair after cancellation. */
export function markPartialReconciliationExit(
  pending: PendingReconciliation | undefined,
  options: SceneVisibilityReconcilerOptions,
): void {
  const id = pending?.exitIds[pending.exitIndex];
  const partial = id === undefined ? undefined : options.mounted.get(id);
  if (partial !== undefined && partial.detachedPathCount > 0) {
    options.orderDirty[partial.band].add(partial.id);
  }
}

export function resetReconciliationBuffers(state: {
  readonly preservePending: boolean;
  readonly preserveExits: boolean;
  readonly entrants: Map<string, MountedSceneElement>;
  readonly exitIds: string[];
  readonly newlyMountedIds: string[];
  readonly runs: PendingMutationRun[];
  readonly exitCursor?: Pick<PendingReconciliation, "exitIndex"> | undefined;
}): void {
  const consumedExits = state.exitCursor?.exitIndex ?? 0;
  if (!state.preservePending) {
    state.entrants.clear();
  }
  if (!state.preserveExits) {
    state.exitIds.length = 0;
  } else if (consumedExits > 0) {
    state.exitIds.splice(0, consumedExits);
  }
  state.newlyMountedIds.length = 0;
  for (const run of state.runs) {
    for (let index = 0; index < run.count; index += 1) {
      run.entries[index] = undefined;
    }
    run.count = 0;
    run.successor = undefined;
  }
}

export function observeRetainedOrder(
  pending: PendingReconciliation,
  entry: MountedSceneElement,
): void {
  if (!pending.retainedOrderPreserved || pending.order.observe(entry, pending.cursor.band)) {
    return;
  }
  if (pending.progressive) {
    finishReconciliationRun(pending);
  }
  pending.retainedOrderPreserved = false;
}

export function addReconciliationMutation(
  pending: PendingReconciliation,
  entry: MountedSceneElement,
  entrant: boolean,
  instrumentation: MutableSceneInstrumentation,
): void {
  const { cursor } = pending;
  cursor.run ??= prepareReconciliationRun(pending, cursor, instrumentation);
  const { run } = cursor;
  if (!pending.progressive && pending.runCount === 0) {
    observeSingleShift(run, entry, entrant);
  }
  run.capacity = recordReconciliationGrowth(run.capacity, run.count + 1, instrumentation);
  run.entries[run.count] = entry;
  run.entrants[run.count] = entrant;
  run.count += 1;
}

/** Runs are staged in reverse paint order. A single end move leaves one rank inversion. */
function observeSingleShift(
  run: PendingMutationRun,
  entry: MountedSceneElement,
  entrant: boolean,
): void {
  if (run.count === 0) {
    run.orderBreak = 0;
  }
  if (run.orderBreak === -1) {
    return;
  }
  if (
    entrant ||
    entry.band !== run.band ||
    entry.detachedPathCount !== 0 ||
    (entry.group === null && entry.paths.length !== 1)
  ) {
    run.orderBreak = -1;
    return;
  }
  const previous = run.entries[run.count - 1];
  if (previous === undefined) {
    return;
  }
  if (
    entry.committedOrderEpoch !== previous.committedOrderEpoch ||
    entry.committedRank === previous.committedRank ||
    firstPath(entry).parentNode !== firstPath(previous).parentNode
  ) {
    run.orderBreak = -1;
  } else if (entry.committedRank > previous.committedRank) {
    run.orderBreak = run.orderBreak === 0 ? run.count : -1;
  }
}

export function createReconciliationCursor(visibility: VisibilityResult): ReconciliationCursor {
  return {
    band: RENDER_BANDS[0],
    index: visibility[RENDER_BANDS[0]].count - 1,
    run: undefined,
    successor: undefined,
  };
}

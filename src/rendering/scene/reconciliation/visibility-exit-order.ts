import type { MountedSceneElement } from "../content/mounted-element";
import type { PendingReconciliation } from "./reconciliation-state";
import { RENDER_BANDS } from "../../../domain/commands/render-bands";
import type { SceneStorePort } from "../types";

type Mounts = ReadonlyMap<string, MountedSceneElement>;

function compareExits(a: MountedSceneElement, b: MountedSceneElement): number {
  return a.band === b.band
    ? a.committedRank - b.committedRank
    : RENDER_BANDS.indexOf(a.band) - RENDER_BANDS.indexOf(b.band);
}

/** Only the unconsumed part of the current list survives a membership retarget. */
export function remainingExitOrder(
  pending: PendingReconciliation | undefined,
): PendingReconciliation["orderedExits"] {
  const order = pending?.orderedExits;
  if (pending === undefined || order === undefined || pending.exitIndex >= order.count) {
    return undefined;
  }
  return { revision: order.revision, count: order.count - pending.exitIndex };
}

function firstOverlap(
  ids: readonly string[],
  count: number,
  mounted: Mounts,
  first: MountedSceneElement,
): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareExits(mounted.get(ids[middle]!)!, first) < 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function isStrictRun(ids: readonly string[], start: number, mounted: Mounts): boolean {
  let previous: MountedSceneElement | undefined;
  for (let index = start; index < ids.length; index += 1) {
    const entry = mounted.get(ids[index]!);
    if (entry === undefined || (previous !== undefined && compareExits(previous, entry) >= 0)) {
      return false;
    }
    previous = entry;
  }
  return true;
}

/** Merge only the overlap with the new fringe. Neither untouched end needs a mount lookup. */
function mergeFringe(ids: string[], prefix: number, mounted: Mounts): boolean {
  if (prefix === ids.length) {
    return true;
  }
  if (!isStrictRun(ids, prefix, mounted)) {
    return false;
  }
  const start = firstOverlap(ids, prefix, mounted, mounted.get(ids[prefix]!)!);
  if (start === prefix) {
    return true;
  }
  let left = start;
  let retained = left < prefix ? mounted.get(ids[left]!) : undefined;
  const merged: string[] = [];
  for (let right = prefix; right < ids.length; right += 1) {
    const next = mounted.get(ids[right]!)!;
    while (retained !== undefined && compareExits(retained, next) <= 0) {
      if (retained !== next) {
        if (compareExits(retained, next) === 0) {
          return false;
        }
        merged.push(retained.id);
      }
      left += 1;
      retained = left < prefix ? mounted.get(ids[left]!) : undefined;
    }
    merged.push(next.id);
  }
  ids.copyWithin(start + merged.length, left, prefix);
  for (let index = 0; index < merged.length; index += 1) {
    ids[start + index] = merged[index]!;
  }
  ids.length = start + merged.length + prefix - left;
  return true;
}

/** History, missing mounts and partial detachments require a fresh, stable order. */
function orderAll(
  ids: string[],
  start: number,
  mounted: Mounts,
  partial: MountedSceneElement | undefined,
): boolean {
  const remaining = new Set<MountedSceneElement>();
  let missing: Set<string> | undefined;
  for (let index = start; index < ids.length; index += 1) {
    const id = ids[index]!;
    const entry = mounted.get(id);
    if (entry === undefined) {
      (missing ??= new Set()).add(id);
    } else if (entry !== partial) {
      remaining.add(entry);
    }
  }
  let write = start;
  let strict = missing === undefined && partial === undefined;
  let previous: MountedSceneElement | undefined;
  const ordered = [...remaining];
  ordered.sort(compareExits);
  for (const entry of ordered) {
    ids[write++] = entry.id;
    if (previous !== undefined && compareExits(previous, entry) === 0) {
      strict = false;
    }
    previous = entry;
  }
  if (missing !== undefined) {
    for (const id of missing) {
      ids[write++] = id;
    }
  }
  ids.length = write;
  return strict;
}

/** A prepared prefix owns no nodes. Rank changes, full targets and fade swaps invalidate it. */
export function prepareVisibilityExitOrder(
  pending: PendingReconciliation,
  options: { readonly mounted: Mounts; readonly store: SceneStorePort },
): boolean {
  if (pending.exitOrderPrepared || !pending.exitScanComplete) {
    return false;
  }
  pending.exitOrderPrepared = true;
  const { exitIds, exitIndex, orderedExits, delta } = pending;
  const { mounted } = options;
  const head = mounted.get(exitIds[exitIndex] ?? "");
  const partial = head !== undefined && head.detachedPathCount > 0 ? head : undefined;
  const start = exitIndex + (partial === undefined ? 0 : 1);
  const prepared = exitIds.length - start > 1;
  const revision =
    delta !== undefined && delta.order === undefined ? options.store.readRevision?.() : undefined;
  const prefix = orderedExits?.revision === revision ? (orderedExits?.count ?? 0) : 0;
  const strict =
    (start === 0 && mergeFringe(exitIds, prefix, mounted)) ||
    orderAll(exitIds, start, mounted, partial);
  pending.orderedExits =
    strict && revision !== undefined ? { revision, count: exitIds.length } : undefined;
  return prepared;
}

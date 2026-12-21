import type { MutableBandVisibility, VisibilityResult } from "./visibility-types";
import { RENDER_BANDS, type RenderBand } from "../../../domain/commands/render-bands";
import type { SceneElementRecord, SceneStorePort } from "../types";
import type { MountedSceneElement } from "../content/mounted-element";
import type { VisibilityMembershipReuse } from "./visibility-membership";

export function createSceneBands<Value>(create: () => Value): Record<RenderBand, Value> {
  return { image: create(), content: create(), highlight: create() };
}

interface VisibilityBand extends MutableBandVisibility {
  readonly records: SceneElementRecord[];
  readonly entrants: SceneElementRecord[];
  capacity: number;
}

export function createVisibilityBands(): Record<RenderBand, VisibilityBand> {
  return createSceneBands(() => ({
    ids: [],
    records: [],
    entrants: [],
    capacity: 0,
    count: 0,
  }));
}

/** A published target never exposes mutable builder counts or scratch arrays. */
export function visibleBands(bands: Record<RenderBand, VisibilityBand>): VisibilityResult {
  const snapshot = ({ ids, count }: VisibilityBand) => ({ ids, count });
  return {
    image: snapshot(bands.image),
    highlight: snapshot(bands.highlight),
    content: snapshot(bands.content),
  };
}

export function compareVisibleRecords(left: SceneElementRecord, right: SceneElementRecord): number {
  return left.rank - right.rank || left.id.localeCompare(right.id);
}

/** Merge new records by their acquired rank. The previous array can still be in use. */
export function mergeVisibleBand(
  band: VisibilityBand,
  visibleRank: (id: string) => number | undefined,
  exited: string[],
): string[] {
  const { entrants } = band;
  entrants.sort(compareVisibleRecords);
  const next: string[] = [];
  let index = 0;
  for (let read = 0; read < band.count; read += 1) {
    const retained = band.ids[read];
    if (retained === undefined) {
      continue;
    }
    const retainedRank = visibleRank(retained);
    if (retainedRank === undefined) {
      exited.push(retained);
      continue;
    }
    while (index < entrants.length) {
      const entry = entrants[index]!;
      const order = entry.rank - retainedRank || entry.id.localeCompare(retained);
      if (order >= 0) {
        break;
      }
      next.push(entry.id);
      index += 1;
    }
    // Removal and restoration may share one publication without changing the previous band.
    if (entrants[index]?.id === retained) {
      index += 1;
    }
    next.push(retained);
  }
  while (index < entrants.length) {
    next.push(entrants[index++]!.id);
  }
  return next;
}

interface EdgeMember {
  readonly id: string;
  readonly rank: number;
}

function edgePosition(
  band: VisibilityBand,
  member: EdgeMember,
  from: number,
  rank: (id: string) => number,
): number {
  let start = from;
  let end = band.count;
  // Successive changes on a scrolling page often have consecutive ranks.
  // Test that gap before searching the untouched suffix.
  if (start < end) {
    const first = band.ids[start]!;
    if (first === member.id || rank(first) > member.rank) {
      return start;
    }
  }
  while (start < end) {
    const middle = (start + end) >>> 1;
    const retained = band.ids[middle]!;
    const order = rank(retained) - member.rank || retained.localeCompare(member.id);
    if (order < 0) {
      start = middle + 1;
    } else {
      end = middle;
    }
  }
  return start;
}

/** Camera fringes supply an exact symmetric difference with stable ranks.
 * Copy untouched runs without rechecking each retained ID's membership. */
export function publishCameraEdges(
  band: VisibilityBand,
  changes: EdgeMember[],
  rank: (id: string) => number,
  delta: { entered: string[]; exited: string[] },
): void {
  const [single] = changes;
  if (single === undefined) {
    return;
  }
  if (changes.length === 1) {
    const index = edgePosition(band, single, 0, rank);
    const next = band.ids.slice(0, band.count);
    if (next[index] === single.id) {
      next.splice(index, 1);
      delta.exited.push(single.id);
    } else {
      next.splice(index, 0, single.id);
      delta.entered.push(single.id);
    }
    band.ids = next;
    band.count = next.length;
    return;
  }
  changes.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  let read = 0;
  const next: (string | undefined)[] = [];
  for (const change of changes) {
    const at = edgePosition(band, change, read, rank);
    while (read < at) {
      next.push(band.ids[read++]);
    }
    if (read < band.count && band.ids[read] === change.id) {
      read += 1;
      delta.exited.push(change.id);
    } else {
      next.push(change.id);
      delta.entered.push(change.id);
    }
  }
  while (read < band.count) {
    next.push(band.ids[read++]);
  }
  band.ids = next;
  band.count = next.length;
}

/** Dense rank changes preserve the retained sequence when its current ranks remain ordered. */
export function retainedVisibleOrderStable(
  previous: readonly (string | undefined)[],
  count: number,
  visibleRank: (id: string) => number | undefined,
): boolean {
  let precedingRank = -Infinity;
  for (let index = 0; index < count; index += 1) {
    const id = previous[index];
    const currentRank = id === undefined ? undefined : visibleRank(id);
    if (currentRank === undefined) {
      continue;
    }
    if (currentRank <= precedingRank) {
      return false;
    }
    precedingRank = currentRank;
  }
  return true;
}

/** Finds the next retained node for an urgent entrant without reading the store. */
export function firstMountedSuccessor(
  visible: { readonly count: number; readonly ids: readonly (string | undefined)[] },
  id: string,
  mounted: ReadonlyMap<string, MountedSceneElement>,
): MountedSceneElement | undefined {
  let found = false;
  for (let index = 0; index < visible.count; index += 1) {
    const candidate = visible.ids[index]!;
    if (found) {
      const entry = mounted.get(candidate);
      if (entry !== undefined) {
        return entry;
      }
    } else {
      found = candidate === id;
    }
  }
  return undefined;
}

export function commitVisibleBands(
  ids: Record<RenderBand, readonly (string | undefined)[]>,
  counts: Record<RenderBand, number>,
  visibility: VisibilityResult,
  proof?: {
    readonly mounted: ReadonlyMap<string, MountedSceneElement>;
    readonly store: SceneStorePort;
    readonly epoch: number;
  },
  membershipReuse?: VisibilityMembershipReuse,
): void {
  let generation = membershipReuse?.beginCommit(visibility);
  for (const band of RENDER_BANDS) {
    const visible = visibility[band];
    ids[band] = visible.ids;
    counts[band] = visible.count;
    if (proof === undefined) {
      continue;
    }
    for (let index = 0; index < visible.count; index += 1) {
      const id = visible.ids[index];
      const entry = id === undefined ? undefined : proof.mounted.get(id);
      const record = entry === undefined ? undefined : proof.store.get(entry.id);
      if (entry !== undefined && record?.band === entry.band && entry.detachedPathCount === 0) {
        entry.committedRank = record.rank;
        entry.committedOrderEpoch = proof.epoch;
        if (generation !== undefined) {
          membershipReuse?.updateRank(entry.id, record.rank);
        }
      } else {
        generation = undefined;
      }
    }
  }
  membershipReuse?.finishCommit(visibility, generation, proof !== undefined);
}

/** Refreshes cached ranks and reports whether the published band may require sorting. */
export function refreshVisibleRanks(
  ids: readonly (string | undefined)[],
  count: number,
  band: RenderBand,
  store: SceneStorePort,
  slots: ReadonlyMap<string, number>,
  ranks: Float64Array,
): boolean {
  let changed = false;
  for (let index = 0; index < count; index += 1) {
    const id = ids[index];
    if (id === undefined) {
      continue;
    }
    const slot = slots.get(id);
    if (slot === undefined) {
      continue;
    }
    const record = store.get(id);
    if (record?.band !== band) {
      continue;
    }
    const { rank } = record;
    if (ranks[slot] === rank) {
      continue;
    }
    ranks[slot] = rank;
    changed = true;
  }
  return changed;
}

export function clearVisibleReferences(values: (string | undefined)[], count: number): void {
  for (let index = 0; index < count; index += 1) {
    values[index] = undefined;
  }
}

export function mountedVisibleIds(
  ordered: readonly (string | undefined)[],
  count: number,
  mounted: ReadonlyMap<string, unknown>,
): string[] {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = ordered[index];
    if (id !== undefined && mounted.has(id)) {
      ids.push(id);
    }
  }
  return ids;
}

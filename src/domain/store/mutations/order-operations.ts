import type { ElementRank, ElementRecord, ImmutableInkElement } from "../types";
import { type RenderBand, renderBandOf } from "../../commands/render-bands";

import { type StoreBands, mutableBand } from "./band-snapshots";
import type { ArrangeAction } from "../../commands/arrange";
import type { DeltaBuilder } from "../delta-builder";
import { arrangementRange } from "./arrangement-mutation";

interface OrderingState {
  readonly bands: StoreBands;
  readonly ranks: Map<string, ElementRank>;
  readonly records: ReadonlyMap<string, ElementRecord>;
}

export class ElementStoreOrdering {
  readonly #arrangeScratch: string[] = [];
  readonly #state: () => OrderingState;

  public constructor(state: () => OrderingState) {
    this.#state = state;
  }

  public arrange(
    band: RenderBand,
    selectedIds: ReadonlySet<string>,
    action: ArrangeAction,
    delta: DeltaBuilder,
  ): boolean {
    const state = this.#state();
    let first = state.bands[band].length;
    let last = -1;
    for (const id of selectedIds) {
      const rank = state.ranks.get(id);
      if (rank?.band !== band) {
        continue;
      }
      first = Math.min(first, rank.rank);
      last = Math.max(last, rank.rank);
    }
    if (last < 0) {
      return false;
    }
    const [start, end] = arrangementRange(state.bands[band].length, { first, last }, action);
    const ids = state.bands[band].slice(start, end);
    if (!arrangeIdsInPlace(ids, selectedIds, action, this.#arrangeScratch)) {
      return false;
    }
    const destination = mutableBand(state.bands, band);
    let changed = false;
    for (let index = start; index < end; index += 1) {
      if (state.bands[band][index] === ids[index - start]) {
        continue;
      }
      destination[index] = ids[index - start]!;
      this.refresh(band, index, delta, true, index + 1);
      changed = true;
    }
    return changed;
  }

  public insert(
    element: ImmutableInkElement,
    placement: "back" | "front",
    delta: DeltaBuilder,
  ): void {
    const state = this.#state();
    const band = renderBandOf(element);
    const ids = mutableBand(state.bands, band);
    if (placement === "front") {
      state.ranks.set(element.id, { band, rank: ids.length });
      ids.push(element.id);
    } else {
      ids.unshift(element.id);
      state.ranks.set(element.id, { band, rank: 0 });
      this.refresh(band, 1, delta, false);
    }
    delta.dirtyBand(band);
  }

  public refresh(
    band: RenderBand,
    start: number,
    delta: DeltaBuilder,
    publishOrder = true,
    end?: number,
  ): void {
    const state = this.#state();
    const ids = state.bands[band];
    let changed = false;
    for (let rank = start; rank < (end ?? ids.length); rank += 1) {
      const id = ids[rank]!;
      const previous = state.ranks.get(id);
      if (previous?.rank === rank && previous.band === band) {
        continue;
      }
      if (previous === undefined) {
        state.ranks.set(id, { band, rank });
      } else {
        previous.band = band;
        previous.rank = rank;
      }
      if (publishOrder) {
        const record = state.records.get(id);
        if (record === undefined) {
          throw new RangeError(`Unknown element ID: ${id}`);
        }
        delta.addOrder(id, record);
      }
      changed = true;
    }
    if (changed) {
      delta.dirtyBand(band);
    }
  }
}

export function assertCompleteBandOrder(
  current: readonly string[],
  band: RenderBand,
  orderedIds: readonly string[],
  bandOf: (id: string) => RenderBand | undefined,
): void {
  if (orderedIds.length !== current.length) {
    throw new RangeError("Band order must be complete.");
  }
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (seen.has(id) || bandOf(id) !== band) {
      throw new RangeError("Band order contains a duplicate, missing, or cross-band ID.");
    }
    seen.add(id);
  }
}

function arrangeIdsInPlace(
  ids: string[],
  selectedIds: ReadonlySet<string>,
  action: ArrangeAction,
  partitionScratch: string[] = [],
): boolean {
  if (ids.length < 2 || selectedIds.size === 0) {
    return false;
  }
  switch (action) {
    case "bring-forward":
      return bringForward(ids, selectedIds);
    case "send-backward":
      return sendBackward(ids, selectedIds);
    case "bring-to-front":
      return stablePartition(ids, selectedIds, true, partitionScratch);
    case "send-to-back":
      return stablePartition(ids, selectedIds, false, partitionScratch);
    default:
      return false;
  }
}

function bringForward(ids: string[], selectedIds: ReadonlySet<string>): boolean {
  let changed = false;
  let index = 0;
  while (index < ids.length) {
    if (!selectedIds.has(ids[index]!)) {
      index += 1;
      continue;
    }
    const runStart = index;
    while (index < ids.length && selectedIds.has(ids[index]!)) {
      index += 1;
    }
    if (index >= ids.length) {
      break;
    }
    const next = ids[index]!;
    for (let move = index; move > runStart; move -= 1) {
      ids[move] = ids[move - 1]!;
    }
    ids[runStart] = next;
    changed = true;
    index += 1;
  }
  return changed;
}

function sendBackward(ids: string[], selectedIds: ReadonlySet<string>): boolean {
  let changed = false;
  let index = ids.length - 1;
  while (index >= 0) {
    if (!selectedIds.has(ids[index]!)) {
      index -= 1;
      continue;
    }
    const runEnd = index;
    while (index >= 0 && selectedIds.has(ids[index]!)) {
      index -= 1;
    }
    if (index < 0) {
      break;
    }
    const previous = ids[index]!;
    for (let move = index; move < runEnd; move += 1) {
      ids[move] = ids[move + 1]!;
    }
    ids[runEnd] = previous;
    changed = true;
    index -= 1;
  }
  return changed;
}

function stablePartition(
  ids: string[],
  selectedIds: ReadonlySet<string>,
  selectedLast: boolean,
  selected: string[],
): boolean {
  selected.length = 0;
  let writeIndex = 0;
  for (const id of ids) {
    if (selectedIds.has(id)) {
      selected.push(id);
    } else {
      ids[writeIndex++] = id;
    }
  }
  if (selected.length === 0 || selected.length === ids.length) {
    return false;
  }
  if (selectedLast) {
    for (const id of selected) {
      ids[writeIndex++] = id;
    }
    return true;
  }
  for (let index = ids.length - selected.length - 1; index >= 0; index -= 1) {
    ids[index + selected.length] = ids[index]!;
  }
  for (let index = 0; index < selected.length; index += 1) {
    ids[index] = selected[index]!;
  }
  return true;
}

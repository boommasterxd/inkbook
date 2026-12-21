import type { ElementMutation, ElementRank, ElementRecord, StoreSliceScheduler } from "../types";
import { type MutationOrder, createUnchangedMutationOrder } from "./mutation-order";
import { MutationPreparationScheduler } from "./mutation-preparation-scheduler";

import { RENDER_BANDS } from "../../commands/render-bands";
import type { RenderBand } from "../../commands/render-bands";
import { retainBandSnapshot } from "./band-snapshots";

interface RemovalSource {
  readonly records: ReadonlyMap<string, ElementRecord>;
  readonly bands: Readonly<Record<RenderBand, readonly string[]>>;
  readonly ranks: ReadonlyMap<string, ElementRank>;
}

/** Store-owned frozen snapshots can serve both public order and private preparation. */
export async function prepareRemovalMutation(
  ids: ReadonlySet<string> | readonly string[],
  source: RemovalSource,
  scheduler: StoreSliceScheduler,
): Promise<
  { readonly mutation: ElementMutation; readonly order: MutationOrder } | "cancelled" | null
> {
  const work = new MutationPreparationScheduler(scheduler);
  const removed: string[] = [];
  const removeIds = new Set<string>();
  const removedByBand = { image: 0, content: 0, highlight: 0 };
  const firstChanged = {
    image: source.bands.image.length,
    content: source.bands.content.length,
    highlight: source.bands.highlight.length,
  };
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each requested ID before updating removal membership and affected ranks.
    if (!(work.checkpoint() || (await work.resume()))) {
      return "cancelled";
    }
    if (!source.records.has(id) || removeIds.has(id)) {
      continue;
    }
    removed.push(id);
    removeIds.add(id);
    const position = source.ranks.get(id)!;
    removedByBand[position.band] += 1;
    firstChanged[position.band] = Math.min(firstChanged[position.band], position.rank);
  }
  if (removed.length === 0) {
    return null;
  }
  const order = createUnchangedMutationOrder(source.bands);
  const changedRanks =
    source.bands.image.length -
    removedByBand.image -
    firstChanged.image +
    source.bands.content.length -
    removedByBand.content -
    firstChanged.content +
    source.bands.highlight.length -
    removedByBand.highlight -
    firstChanged.highlight;
  // A complete map replaces two writes per changed survivor with one per survivor.
  order.ranksComplete = 2 * changedRanks > source.records.size - removed.length;
  for (const band of RENDER_BANDS) {
    // oxlint-disable-next-line no-await-in-loop -- Band preparation shares one scheduler and mutates the same rank patch.
    const next = await prepareRemovalBand(
      band,
      source.bands[band],
      { firstChanged: firstChanged[band], removeIds, order, sourceRanks: source.ranks },
      work,
    );
    if (next === "cancelled") {
      return next;
    }
  }
  if (scheduler.isCancelled?.()) {
    return "cancelled";
  }
  const mutation = Object.freeze({
    bands: Object.freeze({
      image: retainBandSnapshot(order.bands.image),
      content: retainBandSnapshot(order.bands.content),
      highlight: retainBandSnapshot(order.bands.highlight),
    }),
    removeIds: Object.freeze(removed),
  });
  return { mutation, order };
}

async function prepareRemovalBand(
  band: RenderBand,
  current: readonly string[],
  state: Readonly<{
    firstChanged: number;
    removeIds: ReadonlySet<string>;
    order: MutationOrder;
    sourceRanks: ReadonlyMap<string, ElementRank>;
  }>,
  work: MutationPreparationScheduler,
): Promise<void | "cancelled"> {
  const changed = state.firstChanged < current.length;
  if (!changed && !state.order.ranksComplete) {
    return undefined;
  }
  const next: string[] = [];
  for (const id of current) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each band entry before adding its surviving ID and rank.
    if (!(work.checkpoint() || (await work.resume()))) {
      return "cancelled";
    }
    if (changed && state.removeIds.has(id)) {
      continue;
    }
    const rank = next.length;
    if (changed) {
      next.push(id);
    }
    if (changed && rank >= state.firstChanged) {
      state.order.ranks.set(id, { band, rank });
    } else if (state.order.ranksComplete) {
      state.order.ranks.set(id, state.sourceRanks.get(id)!);
    }
  }
  if (changed) {
    state.order.bands[band] = next;
    state.order.dirtyBands[band] = true;
  }
  return undefined;
}

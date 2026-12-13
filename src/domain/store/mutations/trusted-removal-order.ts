import type { ElementMutation, ElementRank } from "../types";
import type { MutationPreparationScheduler } from "./mutation-preparation-scheduler";

import { RENDER_BANDS } from "../../commands/render-bands";
import type { RenderBand } from "../../commands/render-bands";
import type { StoreBands } from "./band-snapshots";

export async function validateTrustedRemovalOrder(
  requested: ElementMutation,
  source: Readonly<{ bands: Readonly<Record<RenderBand, readonly string[]>> }>,
  sourceRanks: ReadonlyMap<string, ElementRank>,
  removeIds: ReadonlySet<string>,
  scheduler: MutationPreparationScheduler,
): Promise<
  | {
      bands: StoreBands;
      ranks: Map<string, ElementRank>;
      dirtyBands: Record<RenderBand, boolean>;
      relativeOrderPreserved: Record<RenderBand, boolean>;
    }
  | "cancelled"
> {
  const bands: StoreBands = {
    image: source.bands.image,
    content: source.bands.content,
    highlight: source.bands.highlight,
  };
  const ranks = new Map<string, ElementRank>();
  const dirtyBands = { image: false, content: false, highlight: false };
  const firstChanged = {
    image: source.bands.image.length,
    content: source.bands.content.length,
    highlight: source.bands.highlight.length,
  };
  for (const id of removeIds) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each removal before updating the first changed rank.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    const rank = sourceRanks.get(id);
    if (rank !== undefined) {
      firstChanged[rank.band] = Math.min(firstChanged[rank.band], rank.rank);
    }
  }
  for (const band of RENDER_BANDS) {
    const next = requested.bands[band];
    dirtyBands[band] = firstChanged[band] < source.bands[band].length;
    if (!dirtyBands[band]) {
      continue;
    }
    const ids: string[] = [];
    bands[band] = ids;
    for (let index = 0; index < next.length; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Admit the next ID before copying the retained band and updating its ranks.
      if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
        return "cancelled";
      }
      const id = next[index]!;
      ids.push(id);
      if (index >= firstChanged[band]) {
        ranks.set(id, { band, rank: index });
      }
    }
  }
  return {
    bands,
    ranks,
    dirtyBands,
    relativeOrderPreserved: { image: true, content: true, highlight: true },
  };
}

import type { ElementMutation, ElementRecord, StoreSliceScheduler } from "../types";
import { type MutationOrder, createUnchangedMutationOrder } from "./mutation-order";
import { type RenderBand, renderBandOf } from "../../commands/render-bands";
import type { InkElementV1 } from "../../schema/public";
import { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import { RENDER_BANDS } from "../../commands/render-bands";
import { prepareInsertionElementSteps } from "./prepared-insertion-element";

interface AppendSource {
  readonly bands: Readonly<Record<RenderBand, readonly string[]>>;
  readonly records: ReadonlyMap<string, ElementRecord>;
}

interface PreparedAppend {
  readonly mutation: ElementMutation;
  readonly order: MutationOrder;
}

/** Private Store producer: new IDs and bands come only from immutable validated elements. */
export async function prepareAppendMutation(
  source: AppendSource,
  requested: readonly InkElementV1[],
  scheduler: StoreSliceScheduler,
): Promise<PreparedAppend | "cancelled" | null> {
  const work = new MutationPreparationScheduler(scheduler);
  const elements: InkElementV1[] = [];
  const inserted: Record<RenderBand, string[]> = { image: [], content: [], highlight: [] };
  const ids = new Set<string>();
  for (const input of requested) {
    // oxlint-disable-next-line no-await-in-loop -- Check the shared deadline before staging the next append input.
    if (!(work.checkpoint() || (await work.resume()))) {
      return "cancelled";
    }
    const pending = work.run(prepareInsertionElementSteps(input));
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    const element = pending instanceof Promise ? await pending : pending;
    if (element === "cancelled") {
      return element;
    }
    if (source.records.has(element.id) || ids.has(element.id)) {
      throw new RangeError("Append requires unique new element IDs.");
    }
    ids.add(element.id);
    elements.push(element);
    inserted[renderBandOf(element)].push(element.id);
  }
  if (elements.length === 0) {
    return null;
  }
  return prepareAppendBands(source.bands, elements, inserted, work, scheduler);
}

async function prepareAppendBands(
  source: AppendSource["bands"],
  elements: InkElementV1[],
  inserted: Readonly<Record<RenderBand, readonly string[]>>,
  work: MutationPreparationScheduler,
  scheduler: StoreSliceScheduler,
): Promise<PreparedAppend | "cancelled"> {
  const order = createUnchangedMutationOrder(source);
  const { bands, ranks, dirtyBands } = order;
  for (const band of RENDER_BANDS) {
    if (inserted[band].length === 0) {
      continue;
    }
    const next: string[] = [];
    for (const id of source[band]) {
      // oxlint-disable-next-line no-await-in-loop -- Copy the next authoritative ID only after scheduler admission.
      if (!(work.checkpoint() || (await work.resume()))) {
        return "cancelled";
      }
      next.push(id);
    }
    for (const id of inserted[band]) {
      // oxlint-disable-next-line no-await-in-loop -- Assign the next rank after admission so it follows the staged band prefix.
      if (!(work.checkpoint() || (await work.resume()))) {
        return "cancelled";
      }
      ranks.set(id, { band, rank: next.length });
      next.push(id);
    }
    bands[band] = next;
    dirtyBands[band] = true;
  }
  if (scheduler.isCancelled?.()) {
    return "cancelled";
  }
  return {
    mutation: { bands, elements: Object.freeze(elements) },
    order,
  };
}

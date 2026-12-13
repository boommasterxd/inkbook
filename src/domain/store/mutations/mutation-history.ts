import type {
  AppliedElementMutation,
  AppliedRetainedElementMutation,
  ElementMutation,
  ElementRecord,
  RetainedElementMutation,
} from "../types";
import { DEFAULT_HISTORY_BYTE_LIMIT } from "../../commands/history";
import type { InkElementV1 } from "../../schema/public";
import type { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import { RENDER_BANDS } from "../../commands/render-bands";
import { RETAINED_ELEMENT_MUTATION } from "../types";
import type { RenderBand } from "../../commands/render-bands";
import { elementMutationPayloadBytes } from "./mutation-payload";
import { mutableElementSteps } from "../records/immutability";
import { requireElementRecord } from "../records/record-access";
import { retainBandSnapshot } from "./band-snapshots";

interface HistorySource {
  readonly bands: Readonly<Record<RenderBand, readonly string[]>>;
  readonly records: ReadonlyMap<string, ElementRecord>;
}

interface HistoryPreparation {
  readonly requested: ElementMutation;
  readonly source: HistorySource;
  readonly desired: ReadonlyMap<string, InkElementV1>;
  readonly removeIds: ReadonlySet<string>;
  readonly dirtyBands?: Readonly<Record<RenderBand, boolean>>;
  readonly ownedPayloadBytes?: number;
  readonly retainedReplay?: boolean;
  readonly retainedOnly?: boolean;
}

const retainedDirections = new WeakSet<ElementMutation>();

export function isRetainedMutationDirection(mutation: ElementMutation): boolean {
  return retainedDirections.has(mutation);
}

export async function prepareMutationHistory(
  state: HistoryPreparation,
  scheduler: MutationPreparationScheduler,
  replay?: AppliedElementMutation,
  trustedRemoval = false,
): Promise<AppliedElementMutation | "cancelled"> {
  if (replay !== undefined) {
    if (state.retainedReplay) {
      return replay;
    }
    const forwardBytes = await estimateMutationBytes(state.requested, scheduler);
    if (forwardBytes === "cancelled") {
      return forwardBytes;
    }
    const reverseBytes = await estimateReverseBytes(state, scheduler);
    if (reverseBytes === "cancelled") {
      return reverseBytes;
    }
    assertPayloadLimit(forwardBytes + reverseBytes + (state.ownedPayloadBytes ?? 0));
    return replay;
  }
  if (state.retainedOnly) {
    return retainedMutationHistory(state);
  }
  const forward = trustedRemoval
    ? state.requested
    : await freezeMutation(state.requested, scheduler);
  if (forward === "cancelled") {
    return forward;
  }
  const reverse = await reverseMutation(state, forward, scheduler);
  if (reverse === "cancelled") {
    return reverse;
  }
  const forwardBytes = await estimateMutationBytes(forward, scheduler);
  if (forwardBytes === "cancelled") {
    return forwardBytes;
  }
  const reverseBytes = await estimateMutationBytes(reverse, scheduler);
  if (reverseBytes === "cancelled") {
    return reverseBytes;
  }
  const payloadBytes = forwardBytes + reverseBytes + (state.ownedPayloadBytes ?? 0);
  assertPayloadLimit(payloadBytes);
  return Object.freeze({ forward, payloadBytes, reverse });
}

function retainedMutationHistory(state: HistoryPreparation): AppliedRetainedElementMutation {
  const forward = retainHistoryDirection(state.requested.bands);
  const reverse = retainHistoryDirection(state.source.bands);
  const payloadBytes =
    (forward.bands.image.length +
      reverse.bands.image.length +
      forward.bands.content.length +
      forward.bands.highlight.length +
      reverse.bands.content.length +
      reverse.bands.highlight.length) *
      80 +
    (state.ownedPayloadBytes ?? 0);
  assertPayloadLimit(payloadBytes);
  return Object.freeze({ forward, reverse, payloadBytes, retainedOnly: true });
}

function retainHistoryDirection(bands: ElementMutation["bands"]): RetainedElementMutation {
  const mutation = Object.freeze<RetainedElementMutation>({
    [RETAINED_ELEMENT_MUTATION]: true,
    bands: Object.freeze({
      image: retainBandSnapshot(bands.image),
      content: retainBandSnapshot(bands.content),
      highlight: retainBandSnapshot(bands.highlight),
    }),
  });
  retainedDirections.add(mutation);
  return mutation;
}

function assertPayloadLimit(bytes: number): void {
  if (bytes > DEFAULT_HISTORY_BYTE_LIMIT) {
    throw new RangeError("Element mutation exceeds the retained history payload limit.");
  }
}

async function estimateReverseBytes(
  { source, desired, removeIds }: HistoryPreparation,
  scheduler: MutationPreparationScheduler,
): Promise<number | "cancelled"> {
  let bytes =
    (source.bands.image.length + source.bands.content.length + source.bands.highlight.length) * 80;
  for (const id of removeIds) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each removal before estimating its contribution to the reverse budget.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    bytes += elementMutationPayloadBytes(requireElementRecord(source.records, id).element);
  }
  for (const id of desired.keys()) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each desired ID before adding its reverse history cost.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    const record = source.records.get(id);
    bytes += record === undefined ? id.length * 2 : elementMutationPayloadBytes(record.element);
  }
  return bytes;
}

async function reverseMutation(
  { source, desired, removeIds, requested, dirtyBands }: HistoryPreparation,
  forward: ElementMutation,
  scheduler: MutationPreparationScheduler,
): Promise<ElementMutation | "cancelled"> {
  const elements: InkElementV1[] = [];
  const removedCreatedIds: string[] = [];
  for (const id of removeIds) {
    // oxlint-disable-next-line no-await-in-loop -- Collect the next removed record in history order after admission.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    elements.push(requireElementRecord(source.records, id).element);
  }
  for (const id of desired.keys()) {
    const current = source.records.get(id);
    // oxlint-disable-next-line no-await-in-loop -- Admit each desired ID before retaining its prior record or removal.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    if (current === undefined) {
      removedCreatedIds.push(id);
    } else {
      elements.push(current.element);
    }
  }
  const reusableBands: Partial<Record<RenderBand, readonly string[]>> = {};
  for (const band of RENDER_BANDS) {
    if (dirtyBands?.[band] === false || requested.bands[band] === source.bands[band]) {
      reusableBands[band] = forward.bands[band];
    } else {
      reusableBands[band] = retainBandSnapshot(source.bands[band]);
    }
  }
  return freezeMutation(
    { bands: source.bands, elements, removeIds: removedCreatedIds },
    scheduler,
    reusableBands,
  );
}

async function freezeMutation(
  mutation: ElementMutation,
  scheduler: MutationPreparationScheduler,
  reusableBands: Readonly<Partial<Record<RenderBand, readonly string[]>>> = {},
): Promise<ElementMutation | "cancelled"> {
  const image = reusableBands.image ?? (await copyFrozen(mutation.bands.image, scheduler));
  if (image === "cancelled") {
    return image;
  }
  const content = reusableBands.content ?? (await copyFrozen(mutation.bands.content, scheduler));
  if (content === "cancelled") {
    return content;
  }
  const highlight =
    reusableBands.highlight ?? (await copyFrozen(mutation.bands.highlight, scheduler));
  if (highlight === "cancelled") {
    return highlight;
  }
  const elements = await copyHistoryElements(mutation.elements ?? [], scheduler);
  if (elements === "cancelled") {
    return elements;
  }
  const removeIds = await copyFrozen(mutation.removeIds ?? [], scheduler);
  if (removeIds === "cancelled") {
    return removeIds;
  }
  return Object.freeze({
    bands: Object.freeze({ image, content, highlight }),
    elements,
    removeIds,
  });
}

async function copyHistoryElements(
  elements: readonly InkElementV1[],
  scheduler: MutationPreparationScheduler,
): Promise<readonly InkElementV1[] | "cancelled"> {
  const copy: InkElementV1[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    const pendingElement = scheduler.run(mutableElementSteps(elements[index]!));
    // oxlint-disable-next-line no-await-in-loop -- Finish copying this owned element before adding the next history entry.
    const element = pendingElement instanceof Promise ? await pendingElement : pendingElement;
    if (element === "cancelled") {
      return element;
    }
    copy.push(element);
  }
  return Object.freeze(copy);
}

async function copyFrozen<T>(
  values: readonly T[],
  scheduler: MutationPreparationScheduler,
): Promise<readonly T[] | "cancelled"> {
  const copy: T[] = [];
  for (let index = 0; index < values.length; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each item before copying the snapshot in source order.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    copy.push(values[index]!);
  }
  return Object.freeze(copy);
}

async function estimateMutationBytes(
  mutation: ElementMutation,
  scheduler: MutationPreparationScheduler,
): Promise<number | "cancelled"> {
  let bytes =
    (mutation.bands.image.length +
      mutation.bands.content.length +
      mutation.bands.highlight.length) *
    80;
  for (const id of mutation.removeIds ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- Check the shared deadline before counting the next removed ID.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    bytes += id.length * 2;
  }
  for (const element of mutation.elements ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- Check the shared deadline before counting the next history element.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    bytes += elementMutationPayloadBytes(element);
  }
  return bytes;
}

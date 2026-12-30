import type { DocumentRuntimeObserver, DocumentRuntimeRequest, UnlockRuntimeBatch } from "../types";
import type { InkElementV1, SnapshotValidationDerivations } from "../../../../domain/schema/public";
import {
  MAX_UNLOCK_BATCH_ELEMENTS,
  MAX_UNLOCK_BATCH_POINT_BYTES,
  strokePointByteLength,
} from "../wire/unlock-batch-limits";

export async function emitUnlockBatches(
  identity: Extract<DocumentRuntimeRequest, { type: "unlock" }>["identity"],
  elements: readonly InkElementV1[],
  derivations: SnapshotValidationDerivations,
  observer: DocumentRuntimeObserver | undefined,
  signal: AbortSignal,
): Promise<number> {
  if (elements.length !== derivations.elements.length) {
    throw new TypeError("Validated element derivations are incomplete.");
  }
  const batches = unlockBatches(identity, elements, derivations);
  let batch = batches.next().value;
  let count = 0;
  while (batch !== undefined) {
    signal.throwIfAborted();
    const next = batches.next().value;
    // oxlint-disable-next-line eslint/no-await-in-loop -- The consumer acknowledges each batch before the next may be published.
    await observer?.unlockBatch(batch, signal, next);
    count += 1;
    batch = next;
  }
  return count;
}

function* unlockBatches(
  identity: UnlockRuntimeBatch["identity"],
  elements: readonly InkElementV1[],
  derivations: SnapshotValidationDerivations,
): Generator<UnlockRuntimeBatch, undefined> {
  let batchIndex = 0;
  let current: InkElementV1[] = [];
  let currentDerivations = [] as (typeof derivations.elements)[number][];
  let currentBytes = 0;
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]!;
    const elementBytes = strokePointByteLength(element);
    if (
      current.length > 0 &&
      (current.length >= MAX_UNLOCK_BATCH_ELEMENTS ||
        currentBytes + elementBytes > MAX_UNLOCK_BATCH_POINT_BYTES)
    ) {
      yield { batchIndex, derivations: currentDerivations, elements: current, identity };
      batchIndex += 1;
      current = [];
      currentDerivations = [];
      currentBytes = 0;
    }
    current.push(element);
    currentDerivations.push(derivations.elements[index]!);
    currentBytes += elementBytes;
  }
  if (current.length > 0) {
    yield { batchIndex, derivations: currentDerivations, elements: current, identity };
  }
}

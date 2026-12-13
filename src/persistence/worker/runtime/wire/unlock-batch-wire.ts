import {
  type PackedElements,
  type RuntimeWireSliceOptions,
  packValidatedElementsChunked,
  unpackValidatedElements,
} from "./element-wire-codec";
import type { UnlockRuntimeBatch } from "../types";
import { assertUnlockBatchWireLimits } from "./unlock-batch-limits";
import { isUnlockPurposeIdentity } from "./unlock-request-wire";
import { requireTransferableBuffer } from "./transferable-bytes";

export interface DocumentRuntimeWireUnlockBatch {
  readonly batchIndex: number;
  readonly derivations: UnlockRuntimeBatch["derivations"];
  readonly elements: PackedElements;
  readonly identity: UnlockRuntimeBatch["identity"];
}

export async function encodeUnlockBatchChunked(
  batch: UnlockRuntimeBatch,
  options: RuntimeWireSliceOptions,
): Promise<{ transfer: Transferable[]; value: DocumentRuntimeWireUnlockBatch }> {
  const elements = await packValidatedElementsChunked(batch.elements, batch.derivations, options);
  return {
    transfer: elements.pointBuffers.map(requireTransferableBuffer),
    value: {
      batchIndex: batch.batchIndex,
      derivations: batch.derivations,
      elements,
      identity: batch.identity,
    },
  };
}

export function decodeUnlockBatch(batch: unknown): UnlockRuntimeBatch {
  if (!isDocumentRuntimeWireUnlockBatch(batch)) {
    throw new TypeError("Worker unlock batch does not match the runtime wire protocol.");
  }
  assertUnlockBatchWireLimits(batch.elements);
  return { ...batch, elements: unpackValidatedElements(batch.elements, batch.derivations) };
}

export function isDocumentRuntimeWireUnlockBatch(
  value: unknown,
): value is DocumentRuntimeWireUnlockBatch {
  return (
    typeof value === "object" &&
    value !== null &&
    "batchIndex" in value &&
    typeof value.batchIndex === "number" &&
    Number.isSafeInteger(value.batchIndex) &&
    value.batchIndex >= 0 &&
    "derivations" in value &&
    Array.isArray(value.derivations) &&
    "identity" in value &&
    isUnlockPurposeIdentity(value.identity) &&
    "elements" in value &&
    isPackedElements(value.elements)
  );
}

function isPackedElements(value: unknown): value is PackedElements {
  return (
    typeof value === "object" &&
    value !== null &&
    "records" in value &&
    Array.isArray(value.records) &&
    "pointBuffers" in value &&
    Array.isArray(value.pointBuffers)
  );
}

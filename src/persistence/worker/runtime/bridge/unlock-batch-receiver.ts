import type { PendingBridgeRequest, WorkerBridgeEndpoint } from "./worker-bridge-contracts";
import type { BridgeUnlockBatch } from "./bridge-messages";
import type { ModelPointReferences } from "./model-point-references";
import type { UnlockRuntimeBatch } from "../types";
import { acknowledgePathBatch } from "./scene-bridge-control";
import { decodeUnlockBatch } from "../wire/wire-codec";
import { matchesUnlockBatchIdentity } from "./request-result-validation";

export function adoptUnlockBatch(
  message: BridgeUnlockBatch,
  pending: PendingBridgeRequest,
  endpoint: WorkerBridgeEndpoint,
  pointReferences: ModelPointReferences,
  isPending: () => boolean,
  reject: () => void,
): void {
  if (
    !pending.acceptsUnlockBatches ||
    pending.batchAdoptionPending ||
    message.batch.batchIndex !== pending.nextUnlockBatchIndex
  ) {
    reject();
    return;
  }
  let batch: UnlockRuntimeBatch;
  try {
    if (!matchesUnlockBatchIdentity(message.batch, pending.request)) {
      reject();
      return;
    }
    batch = decodeUnlockBatch(message.batch);
  } catch {
    reject();
    return;
  }
  pending.batchAdoptionPending = true;
  void Promise.resolve(pending.observer?.unlockBatch(batch, pending.abortController.signal)).then(
    () => {
      if (!isPending()) {
        return;
      }
      pointReferences.stageUnlock(batch);
      pending.adoptedElementCount += batch.elements.length;
      pending.batchAdoptionPending = false;
      pending.nextUnlockBatchIndex += 1;
      acknowledgePathBatch(endpoint, message, true);
    },
    reject,
  );
}

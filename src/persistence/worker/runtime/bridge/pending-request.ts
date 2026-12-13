import type {
  DocumentRuntimeObserver,
  DocumentRuntimeRequest,
  DocumentRuntimeResult,
} from "../types";
import type { PendingBridgeRequest } from "./worker-bridge-contracts";
import { ScenePathReceiver } from "./scene-path-receiver";

export function createPendingRequest(
  request: DocumentRuntimeRequest,
  observer: DocumentRuntimeObserver | undefined,
  resolve: (result: DocumentRuntimeResult) => void,
  reject: (error: Error) => void,
): PendingBridgeRequest {
  const sceneReceiver = new ScenePathReceiver(request);
  return {
    sceneReceiver,
    acceptsUnlockBatches: request.type === "unlock",
    adoptedElementCount: 0,
    abortController: new AbortController(),
    batchAdoptionPending: false,
    nextUnlockBatchIndex: 0,
    observer,
    reject,
    request: sceneReceiver.request ?? request,
    resultAdoptionPending: false,
    resolve,
    cancelTimeout: undefined,
  };
}

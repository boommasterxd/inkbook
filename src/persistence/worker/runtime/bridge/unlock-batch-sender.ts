import type { DocumentRuntimeObserver, DocumentRuntimePort, UnlockRuntimeBatch } from "../types";
import type { ModelPointReferences } from "./model-point-references";
import { encodeUnlockBatchChunked } from "../wire/wire-codec";
import { prepareDuringUnlock } from "../unlock-preparation";

type Packet = Awaited<ReturnType<typeof encodeUnlockBatchChunked>>;
type Dispatch = (packet: Packet, signal: AbortSignal) => Promise<void>;

/** One request, one outstanding acknowledgement and at most one unsent packet. */
export function createUnlockBatchSender(
  runtime: DocumentRuntimePort,
  references: ModelPointReferences,
  dispatch: Dispatch,
): DocumentRuntimeObserver["unlockBatch"] {
  let prepared: { batch: UnlockRuntimeBatch; packet: Packet } | undefined;
  const encode = (batch: UnlockRuntimeBatch, signal: AbortSignal) =>
    encodeUnlockBatchChunked(batch, { checkpoint: () => runtime.checkpoint?.(signal), signal });
  return async (batch, signal, next) => {
    signal.throwIfAborted();
    const packet = prepared?.batch === batch ? prepared.packet : await encode(batch, signal);
    prepared = undefined;
    signal.throwIfAborted();
    if (next === undefined) {
      await dispatch(packet, signal);
    } else {
      const encoded = await prepareDuringUnlock(
        signal,
        (shared) => dispatch(packet, shared),
        (shared) => encode(next, shared),
      );
      prepared = { batch: next, packet: encoded };
    }
    signal.throwIfAborted();
    references.stageUnlock(batch);
  };
}

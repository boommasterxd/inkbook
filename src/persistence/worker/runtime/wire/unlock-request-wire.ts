import type { UnlockRuntimeBatch, UnlockRuntimeRequest } from "../types";
import { SafeStaticProof } from "../../../serialization/input/safe-static-proof";
import { exclusiveTransferBytes } from "./transferable-bytes";
import { isNativeUint8Array } from "../../../serialization/transfer-array";

export interface UnlockWireRequest extends Omit<UnlockRuntimeRequest, "safeStaticProof"> {
  readonly trustedSafeStatic?: {
    readonly outputHash: string;
    readonly totalBytes: number;
    readonly unadjustedTextRuns?: number;
  };
}

/** Only authentic host-owned evidence crosses the internal bundled-worker channel. */
export function encodeUnlockRequest(request: UnlockRuntimeRequest) {
  const { safeStaticProof, ...remaining } = request;
  if (safeStaticProof !== undefined && !SafeStaticProof.isAuthentic(safeStaticProof)) {
    throw new TypeError("Unlock proof is not owned safe SVG evidence.");
  }
  const input = isNativeUint8Array(request.input)
    ? exclusiveTransferBytes(request.input)
    : request.input;
  const value: UnlockWireRequest = {
    ...remaining,
    input,
    ...(safeStaticProof === undefined
      ? {}
      : {
          trustedSafeStatic: {
            outputHash: safeStaticProof.outputHash,
            totalBytes: safeStaticProof.totalBytes,
            ...(safeStaticProof.unadjustedTextRuns === undefined
              ? {}
              : {
                  unadjustedTextRuns: safeStaticProof.unadjustedTextRuns,
                }),
          },
        }),
  };
  return { transfer: isNativeUint8Array(input) ? [input.buffer] : [], value };
}

/** The owned worker channel is an internal producer, never a persisted-file codec. */
export function decodeUnlockRequest(request: UnlockWireRequest): UnlockRuntimeRequest {
  const { trustedSafeStatic, ...remaining } = request;
  if ("safeStaticProof" in request) {
    throw new TypeError("Unlock wire proof is malformed.");
  }
  return {
    ...remaining,
    ...(trustedSafeStatic === undefined
      ? {}
      : {
          safeStaticProof: SafeStaticProof.fromTrustedProducer(
            trustedSafeStatic.outputHash,
            trustedSafeStatic.totalBytes,
            trustedSafeStatic.unadjustedTextRuns,
          ),
        }),
  };
}

export function isUnlockPurposeIdentity(value: unknown): value is UnlockRuntimeBatch["identity"] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("sessionId" in value) ||
    !("workerEpoch" in value) ||
    !("operationId" in value) ||
    !("purpose" in value)
  ) {
    return false;
  }
  return (
    typeof value.sessionId === "string" &&
    typeof value.workerEpoch === "number" &&
    Number.isSafeInteger(value.workerEpoch) &&
    typeof value.operationId === "number" &&
    Number.isSafeInteger(value.operationId) &&
    (value.purpose === "recovery" || value.purpose === "unlock")
  );
}

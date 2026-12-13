import type {
  DocumentExportRequest,
  DocumentRuntimeObserver,
  DocumentRuntimeRequest,
  DocumentRuntimeResult,
  ModelSyncRuntimeRequest,
  PrepareScenePathsRuntimeRequest,
  RuntimeSliceContext,
} from "../types";
import type { DocumentModelRuntime, ModelExportResult } from "./document-model";
import type { ExportResult } from "../../protocol";
import { emitUnlockBatches } from "./unlock-batches";
import { runClipboardRequest } from "./runtime-clipboard";
import { runImportInkRequest } from "./runtime-ink-import";
import { runPrepareExportGeometry } from "./runtime-export-geometry";

export function runDocumentOperation(
  model: DocumentModelRuntime,
  request: Exclude<DocumentRuntimeRequest, DocumentExportRequest | PrepareScenePathsRuntimeRequest>,
  context: RuntimeSliceContext | undefined,
  observer: DocumentRuntimeObserver | undefined,
  signal: AbortSignal,
  createId: () => string,
): Promise<DocumentRuntimeResult> {
  switch (request.type) {
    case "unlock":
      return runUnlockRequest(model, request, context, observer);
    case "import-ink":
      return runImportInkRequest(model, request, context!, signal);
    case "prepare-export-geometry":
      return runPrepareExportGeometry(request, context);
    case "clipboard-encode":
    case "clipboard-decode":
    case "clipboard-plan-paste":
      return runClipboardRequest(model, request, context, createId);
    case "model-sync-full":
    case "model-sync-incremental":
      return runModelSyncRequest(model, request, context);
    case "verify-output":
      return runVerifyOutputRequest(model, request, context);
    default:
      throw new TypeError("Unsupported document worker operation.");
  }
}

export function runtimeExportResult(
  request: DocumentExportRequest,
  result: ModelExportResult,
): ExportResult {
  const identity = {
    exportGeneration: request.exportGeneration,
    modelRevision: request.modelRevision,
    sessionId: request.sessionId,
    workerEpoch: request.workerEpoch,
  };
  if (!result.ok) {
    return {
      ...identity,
      error: { code: result.code, retryable: result.retryable },
      type: "export-failure",
    };
  }
  return {
    ...identity,
    integrityManifest: result.integrityManifest,
    output: result.output,
    outputHash: result.hash,
    totalBytes: result.totalBytes,
    type: "export-success",
  };
}

async function runModelSyncRequest(
  model: DocumentModelRuntime,
  request: ModelSyncRuntimeRequest,
  context: RuntimeSliceContext | undefined,
): Promise<DocumentRuntimeResult> {
  await model.synchronize(request, context);
  return {
    identity: request.identity,
    modelRevision: request.modelRevision,
    type: "model-sync-success",
  };
}

async function runVerifyOutputRequest(
  model: DocumentModelRuntime,
  request: Extract<DocumentRuntimeRequest, { type: "verify-output" }>,
  context: RuntimeSliceContext | undefined,
): Promise<DocumentRuntimeResult> {
  const parsed = await model.verifyOutput(request.input, context, {
    ...(request.expectedBytes === undefined ? {} : { expectedBytes: request.expectedBytes }),
    versionPolicy:
      request.versionPolicy ?? (request.identity.purpose === "read-back" ? "current" : "editable"),
    ...(request.identity.purpose === "preflight" && request.confirmedBase !== undefined
      ? { confirmedBase: request.confirmedBase }
      : {}),
  });
  return {
    identity: request.identity,
    persisted: parsed === null ? { type: "unreadable" } : { ...parsed, type: "confirmed" },
    type: "verify-output-success",
  };
}

async function runUnlockRequest(
  model: DocumentModelRuntime,
  request: Extract<DocumentRuntimeRequest, { type: "unlock" }>,
  context: RuntimeSliceContext | undefined,
  observer: DocumentRuntimeObserver | undefined,
): Promise<DocumentRuntimeResult> {
  let batchCount = 0;
  const unlocked = await model.unlock(
    request.input,
    context,
    async (snapshot, derivations, adoptionSignal) => {
      batchCount = await emitUnlockBatches(
        request.identity,
        snapshot.elements,
        derivations,
        observer,
        adoptionSignal,
      );
    },
    request.safeStaticProof,
  );
  const { snapshot } = unlocked;
  return {
    identity: request.identity,
    lockedHeight: unlocked.lockedHeight,
    outputHash: unlocked.outputHash,
    requiresCanonicalRewrite: unlocked.requiresCanonicalRewrite,
    sourceVersion: unlocked.sourceVersion,
    snapshot: {
      batchCount,
      elementCount: snapshot.elements.length,
      format: snapshot.format,
      page: snapshot.page,
      revision: snapshot.revision,
      version: snapshot.version,
      ...(snapshot.imageResources === undefined ? {} : { imageResources: snapshot.imageResources }),
      ...(snapshot.fontResources === undefined ? {} : { fontResources: snapshot.fontResources }),
    },
    type: "unlock-success",
  };
}

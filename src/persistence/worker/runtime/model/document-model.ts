import * as preparedPaths from "./prepared-pressure-path-adoption";
import type {
  ClipboardCandidates,
  ClipboardResult,
  ClipboardWritePayload,
  DecodedClipboard,
  PasteInvocation,
  PastePlan,
  PasteRepeatState,
} from "../../../clipboard/types";
import type { DocumentExportRequest, ModelSyncRuntimeRequest, RuntimeSliceContext } from "../types";
import {
  IncrementalDocumentSerializer,
  deriveDocumentIntegrityManifestFromContentDigest,
} from "../../../serialization/public";
import type { InkSnapshotV1, StrokeSamplesV1 } from "../../../../domain/schema/public";
export { RuntimeModelError } from "./runtime-model-error";
import {
  type RuntimeStrokeSamples,
  copyElementsToRuntime,
  copySnapshotToRuntime,
  hasRuntimeStrokeSamples,
} from "./runtime-elements";
import {
  clipboardWriteResult,
  decodeClipboardChunked,
  encodeModelSelection,
  encodeRuntimeSelectionWrite,
  missingClipboardSelection,
} from "./fallback-clipboard-codec";
import {
  completeSerializationSteps,
  consumeSerializationSteps,
} from "../../../serialization/output/serialization-model-preparation";
import { planPaste, planPasteSliced, resolvePasteTarget } from "../../../clipboard/operations";
import type { DocumentIntegrityManifest } from "../../../serialization/metadata/document-integrity-manifest";
import { ModelCachePrewarm } from "./model-cache-prewarm";
import type { OutputVerificationOptions } from "./verified-output-proofs";
import { RuntimeModelError } from "./runtime-model-error";
import type { SafeStaticProof } from "../../../serialization/input/safe-static-proof";
import { ValidatedClipboardCache } from "./validated-clipboard-cache";
import type { ValidatedSnapshotConsumer } from "../../../serialization/metadata/validated-snapshot-adoption";
import { VerifiedOutputProofs } from "./verified-output-proofs";
import { prepareModelUpdate } from "./model-update-preparation";
import { prepareScenePaths } from "./prepare-scene-paths";
import { resolveClipboardPayload } from "../../../clipboard/codec";
import { unlockRuntimeModel } from "./model-unlock";

export type ModelExportResult =
  | { readonly code: string; readonly ok: false; readonly retryable: boolean }
  | {
      readonly hash: string;
      readonly integrityManifest: DocumentIntegrityManifest;
      readonly ok: true;
      readonly output: string | Uint8Array;
      readonly totalBytes: number;
    };

export interface ModelUnlockResult {
  readonly lockedHeight: number;
  readonly outputHash: string;
  readonly requiresCanonicalRewrite: boolean;
  readonly snapshot: InkSnapshotV1;
  readonly sourceVersion: number;
}

interface SlicedPasteOptions {
  readonly commandTimestamp: number;
  readonly context: RuntimeSliceContext;
  readonly createId: () => string;
  readonly invocation: PasteInvocation;
  readonly previousRepeat?: PasteRepeatState;
}

type IncrementalModelRequest =
  | Extract<DocumentExportRequest, { type: "export-incremental" }>
  | Extract<ModelSyncRuntimeRequest, { type: "model-sync-incremental" }>;

export class DocumentModelRuntime {
  readonly #clipboard: ValidatedClipboardCache | undefined;
  readonly #outputProofs = new VerifiedOutputProofs();
  #pointCopies = new WeakMap<StrokeSamplesV1, RuntimeStrokeSamples>();
  readonly #serializer = new IncrementalDocumentSerializer();
  readonly #prewarm = new ModelCachePrewarm(this.#serializer);
  #modelRevision: number | null = null;

  public constructor(readonly ownsTransferredSamples = false) {
    this.#clipboard = ownsTransferredSamples ? new ValidatedClipboardCache() : undefined;
  }

  public get modelRevision(): number | null {
    return this.#modelRevision;
  }

  public get instrumentation() {
    return {
      ...this.#serializer.instrumentation,
      ...this.#prewarm.instrumentation,
      clipboardJsonBytes: this.#clipboard?.jsonBytes ?? 0,
      retainedCompleteOutputBytes: 0,
    };
  }

  public async unlock(
    input: string | Uint8Array,
    sliceContext?: RuntimeSliceContext,
    onValidatedSnapshot?: ValidatedSnapshotConsumer,
    safeStaticProof?: SafeStaticProof,
  ): Promise<ModelUnlockResult> {
    this.#clipboard?.clear();
    return unlockRuntimeModel(
      input,
      {
        serializer: this.#serializer,
        pointCopies: this.#pointCopies,
        ownsTransferredSamples: this.ownsTransferredSamples,
        confirm: () => this.#confirmSynchronization(),
      },
      sliceContext,
      onValidatedSnapshot,
      safeStaticProof,
    );
  }

  public async verifyOutput(
    input: string | Uint8Array,
    sliceContext?: RuntimeSliceContext,
    options?: OutputVerificationOptions,
  ): Promise<{ readonly outputHash: string; readonly revision: number } | null> {
    return this.#outputProofs.verify(input, sliceContext, options);
  }

  public initialize(snapshot: InkSnapshotV1): void {
    this.#clipboard?.clear();
    this.#outputProofs.clear();
    const result = this.#serializer.resetRuntime(this.#runtimeSnapshot(snapshot), true);
    if (!result.ok) {
      throw new RuntimeModelError(result.error.code, false);
    }
    this.#confirmSynchronization();
  }

  public clear(): void {
    this.#clipboard?.clear();
    this.#outputProofs.clear();
    this.#serializer.clear();
    this.#pointCopies = new WeakMap();
    this.#prewarm.reset();
    this.#modelRevision = null;
  }

  public async export(
    request: DocumentExportRequest,
    sliceContext?: RuntimeSliceContext,
  ): Promise<ModelExportResult> {
    const proofEpoch = this.#outputProofs.epoch;
    let preparation: Awaited<ReturnType<typeof prepareModelUpdate>> | undefined;
    try {
      if (sliceContext !== undefined) {
        preparation = await prepareModelUpdate({
          serializer: this.#serializer,
          request,
          context: sliceContext,
          pointCopies: this.#pointCopies,
          ownsSamples: this.ownsTransferredSamples,
        });
      }
      const update =
        preparation?.result ??
        (request.type === "export-full"
          ? this.#resetForExport(request.snapshot, request.modelRevision)
          : this.#applyIncremental(request));
      if (!update.ok) {
        return failure(update.error.code, true);
      }
      await preparedPaths.acceptPreparedPressurePaths(request, this.#serializer, sliceContext);
      const serialized = await this.#serializeRuntimeChunked(sliceContext);
      if (!serialized.ok) {
        return failure(serialized.error.code, true);
      }
      const integrityManifest = deriveDocumentIntegrityManifestFromContentDigest(
        serialized.value.snapshot,
        serialized.value.snapshotHash,
      );
      sliceContext?.signal.throwIfAborted();
      this.#outputProofs.acceptExport(
        serialized.value.hash,
        serialized.value.snapshot.revision,
        proofEpoch,
      );
      this.#modelRevision = serialized.value.snapshot.revision;
      preparation?.confirm();
      this.#prewarm.reset(
        this.#serializer.hasCompleteFragmentCache() ? this.#serializer.currentElementCount() : 0,
      );
      return {
        hash: serialized.value.hash,
        integrityManifest,
        ok: true,
        output: serialized.value.svg,
        totalBytes: serialized.value.totalBytes,
      };
    } catch (error) {
      return failure(error instanceof RuntimeModelError ? error.code : "runtime-failure", false);
    } finally {
      preparation?.discard();
    }
  }

  public synchronize(request: ModelSyncRuntimeRequest): void;
  public synchronize(
    request: ModelSyncRuntimeRequest,
    context: RuntimeSliceContext | undefined,
  ): void | Promise<void>;
  public synchronize(
    request: ModelSyncRuntimeRequest,
    context?: RuntimeSliceContext,
  ): void | Promise<void> {
    if (context !== undefined) {
      return prepareModelUpdate({
        serializer: this.#serializer,
        request,
        context,
        pointCopies: this.#pointCopies,
        ownsSamples: this.ownsTransferredSamples,
      }).then((preparation) => {
        try {
          if (!preparation.result.ok) {
            throw new RuntimeModelError(preparation.result.error.code, true);
          }
          this.#confirmSynchronization();
          preparation.confirm();
        } finally {
          preparation.discard();
        }
      });
    }
    const update =
      request.type === "model-sync-full"
        ? this.#resetForExport(request.snapshot, request.modelRevision)
        : this.#applyIncremental(request);
    if (!update.ok) {
      throw new RuntimeModelError(update.error.code, true);
    }
    this.#confirmSynchronization();
    return undefined;
  }
  #confirmSynchronization(): void {
    const revision = this.#serializer.currentRevision();
    if (revision === null) {
      throw new RuntimeModelError("snapshot-invalid", false);
    }
    this.#modelRevision = revision;
    this.#prewarm.reset();
  }

  public async prepareScenePaths(
    request: import("../types").PrepareScenePathsRuntimeRequest,
    context: { readonly signal: AbortSignal; checkpoint(): Promise<void> | undefined },
    progress?: import("./prepare-scene-paths").ScenePathProgress,
  ): Promise<import("../types").PreparedScenePathsRuntimeSuccess["paths"]> {
    return prepareScenePaths(
      request,
      context,
      this.#serializer,
      () => {
        this.#validatedPasteState(request.basisRevision);
      },
      progress,
    );
  }

  public encodeClipboard(
    basisRevision: number,
    selectedIds: readonly string[],
  ): ClipboardResult<ClipboardWritePayload> {
    this.#validatedPasteState(basisRevision);
    const selected = completeSerializationSteps(this.#serializer.selectionSteps(selectedIds));
    if (selected === null) {
      return missingClipboardSelection();
    }
    return encodeRuntimeSelectionWrite(selected, selectedIds, this.#serializer);
  }

  public async encodeClipboardSliced(
    basisRevision: number,
    selectedIds: readonly string[],
    context: RuntimeSliceContext,
  ): Promise<ClipboardResult<ClipboardWritePayload>> {
    this.#validatedPasteState(basisRevision);
    const selected = await consumeSerializationSteps(
      this.#serializer.selectionSteps(selectedIds),
      context,
    );
    context.signal.throwIfAborted();
    this.#validatedPasteState(basisRevision);
    if (selected === null) {
      return missingClipboardSelection();
    }
    const encoded = await encodeModelSelection(selected, context, this.#serializer);
    context.signal.throwIfAborted();
    this.#validatedPasteState(basisRevision);
    this.#clipboard?.remember(encoded);
    return clipboardWriteResult(encoded);
  }

  public decodeClipboard(
    basisRevision: number,
    candidates: ClipboardCandidates,
  ): ClipboardResult<DecodedClipboard> {
    this.#validatedPasteState(basisRevision);
    return resolveClipboardPayload(candidates);
  }

  public async decodeClipboardSliced(
    basisRevision: number,
    candidates: ClipboardCandidates,
    context: RuntimeSliceContext,
  ): Promise<ClipboardResult<DecodedClipboard>> {
    this.#validatedPasteState(basisRevision);
    return decodeClipboardChunked(candidates, context);
  }

  public planClipboardPaste(
    basisRevision: number,
    candidates: ClipboardCandidates,
    invocation: PasteInvocation,
    commandTimestamp: number,
    createId: () => string,
    previousRepeat?: PasteRepeatState,
  ): ClipboardResult<PastePlan> {
    const { page, facts } = this.#validatedPasteState(basisRevision);
    const decoded = resolveClipboardPayload(candidates);
    if (!decoded.ok) {
      return decoded;
    }
    return planPaste({
      commandTimestamp,
      createId,
      decoded: decoded.value,
      page,
      ...(previousRepeat === undefined ? {} : { previousRepeat }),
      target: resolvePasteTarget(invocation),
      validatedModel: { facts, hasExistingId: (id) => this.#serializer.hasElement(id) },
    });
  }

  public async planClipboardPasteSliced(
    basisRevision: number,
    candidates: ClipboardCandidates,
    options: SlicedPasteOptions,
  ): Promise<ClipboardResult<PastePlan>> {
    options.context.signal.throwIfAborted();
    this.#validatedPasteState(basisRevision);
    const decoded = await decodeClipboardChunked(candidates, options.context, this.#clipboard);
    options.context.signal.throwIfAborted();
    const { page, facts } = this.#validatedPasteState(basisRevision);
    if (!decoded.ok) {
      return decoded;
    }
    return planPasteSliced(
      {
        commandTimestamp: options.commandTimestamp,
        createId: options.createId,
        decoded: decoded.value,
        page,
        ...(options.previousRepeat === undefined ? {} : { previousRepeat: options.previousRepeat }),
        target: resolvePasteTarget(options.invocation),
        validatedModel: { facts, hasExistingId: (id) => this.#serializer.hasElement(id) },
      },
      options.context,
      () => {
        this.#validatedPasteState(basisRevision);
      },
    );
  }

  public prewarmOne(context: RuntimeSliceContext): Promise<boolean> {
    return this.#prewarm.prewarmOne(this.#modelRevision, context);
  }

  #resetForExport(snapshot: InkSnapshotV1, modelRevision: number) {
    if (snapshot.revision !== modelRevision) {
      throw new RuntimeModelError("revision-mismatch", false);
    }
    // Unowned samples are privately copied; transfers and immutable Store samples may be borrowed.
    return this.#serializer.resetRuntime(this.#runtimeSnapshot(snapshot), true);
  }

  #applyIncremental(request: IncrementalModelRequest) {
    const ownsSamples = this.ownsTransferredSamples;
    const changedElements =
      request.changedElements === undefined
        ? undefined
        : copyElementsToRuntime(request.changedElements, this.#pointCopies, ownsSamples);
    return this.#serializer.applyDelta(
      {
        ...request,
        ...(changedElements === undefined ? {} : { changedElements }),
      },
      true,
    );
  }

  #serializeRuntimeChunked(sliceContext?: RuntimeSliceContext) {
    return this.#serializer.serializeRuntimeChunked({
      ...(sliceContext === undefined
        ? {}
        : { checkpoint: sliceContext.checkpoint, signal: sliceContext.signal }),
      ...(sliceContext?.workProfile === undefined
        ? {}
        : { sliceByteLimit: sliceContext.workProfile.outputByteLimit }),
    });
  }

  #runtimeSnapshot(snapshot: InkSnapshotV1): InkSnapshotV1 {
    return this.ownsTransferredSamples && hasRuntimeStrokeSamples(snapshot)
      ? snapshot
      : copySnapshotToRuntime(snapshot, this.#pointCopies, undefined, this.ownsTransferredSamples);
  }
  #validatedPasteState(revision: number) {
    if (this.#modelRevision !== revision || this.#serializer.currentRevision() !== revision) {
      throw new RuntimeModelError("basis-revision-mismatch", true);
    }
    const page = this.#serializer.currentPage();
    const facts = this.#serializer.currentAggregateFacts();
    if (page === null || facts === null) {
      throw new RuntimeModelError("snapshot-invalid", false);
    }
    return { facts, page };
  }
}

function failure(code: string, retryable: boolean): ModelExportResult {
  return { code, ok: false, retryable };
}

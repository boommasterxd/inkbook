import type {
  ClipboardCandidates,
  ClipboardResult,
  ClipboardWritePayload,
  DecodedClipboard,
  PasteInvocation,
  PastePlan,
  PasteRepeatState,
} from "../../clipboard/types";
import type {
  ElementValidationDerivation,
  FontResourceV2,
  ImageResourceV3,
  InkElementV1,
  InkSnapshotV1,
  PageV1,
} from "../../../domain/schema/public";
import type {
  ExportIdentity,
  ExportRequest,
  ExportResult,
  ExportSuccess,
  PurposeOperationIdentity,
  VerifiedPersistedOutput,
} from "../protocol";
import type { ExportInterval } from "../../../domain/export/export-pagination";
import type { ObsidianInkWarningCode } from "../../import/obsidian-ink/warnings";
import type { SafeStaticProof } from "../../serialization/input/safe-static-proof";

export type DocumentExportRequest = ExportRequest<InkElementV1, PageV1, InkSnapshotV1>;

interface ModelSyncIdentity {
  readonly identity: PurposeOperationIdentity;
  readonly modelRevision: number;
}

export interface FullModelSyncRuntimeRequest extends ModelSyncIdentity {
  readonly baseModelRevision: null;
  readonly snapshot: InkSnapshotV1;
  readonly type: "model-sync-full";
}

export interface IncrementalModelSyncRuntimeRequest extends ModelSyncIdentity {
  readonly baseModelRevision: number;
  readonly changedElementDerivations?: readonly ElementValidationDerivation[];
  readonly changedElements?: readonly InkElementV1[];
  readonly fontResources?: readonly FontResourceV2[];
  readonly imageResources?: readonly ImageResourceV3[];
  readonly orderChanges?: Readonly<
    Partial<Record<"image" | "content" | "highlight", readonly string[]>>
  >;
  readonly page?: PageV1;
  readonly removedIds?: readonly string[];
  readonly type: "model-sync-incremental";
}

export type ModelSyncRuntimeRequest =
  FullModelSyncRuntimeRequest | IncrementalModelSyncRuntimeRequest;

export interface UnlockRuntimeRequest {
  readonly identity: PurposeOperationIdentity;
  readonly input: string | Uint8Array;
  readonly type: "unlock";
  readonly safeStaticProof?: SafeStaticProof;
}

/** IDs are in visible-first order; no source-file presentation paths are accepted. */
export interface PrepareScenePathsRuntimeRequest {
  readonly speculative?: boolean;
  /** Speculative leading contours admitted during navigation; visible work supersedes them. */
  readonly navigationReserve?: boolean;
  /** Offer this exact-viewport prefix before preparing overscan contours. */
  readonly visibleCount?: number;
  /** Positive remaining contour capacity; defaults to the 4 MiB protocol limit. */
  readonly maxBytes?: number;
  /** Complete contours go to scenePaths; the terminal paths array is then empty. */
  readonly streamProgress?: boolean;
  readonly basisRevision: number;
  readonly identity: PurposeOperationIdentity;
  readonly ids: readonly string[];
  readonly type: "prepare-scene-paths";
}

export interface PreparedScenePathsRuntimeSuccess {
  readonly basisRevision: number;
  readonly identity: PurposeOperationIdentity;
  readonly paths: readonly import("../../../domain/geometry/prepared-scene-paths").PreparedScenePathEntry[];
  readonly type: "prepare-scene-paths-success";
}

interface EncodeClipboardRuntimeRequest {
  readonly basisRevision: number;
  readonly identity: PurposeOperationIdentity;
  readonly selectedIds: readonly string[];
  readonly type: "clipboard-encode";
}

interface DecodeClipboardRuntimeRequest {
  readonly basisRevision: number;
  readonly candidates: ClipboardCandidates;
  readonly identity: PurposeOperationIdentity;
  readonly type: "clipboard-decode";
}

interface PlanClipboardPasteRuntimeRequest {
  readonly basisRevision: number;
  readonly candidates: ClipboardCandidates;
  readonly commandTimestamp: number;
  readonly identity: PurposeOperationIdentity;
  readonly invocation: PasteInvocation;
  readonly previousRepeat?: PasteRepeatState;
  readonly type: "clipboard-plan-paste";
}

interface VerifyRuntimeRequest {
  /** Scalar evidence supplied only by the owning save coordinator, never by file markup. */
  readonly confirmedBase?: { readonly outputHash: string; readonly revision: number };
  readonly expectedBytes?: number;
  readonly identity: PurposeOperationIdentity;
  readonly input: string | Uint8Array;
  readonly type: "verify-output";
  readonly versionPolicy?: "current" | "editable";
}

export interface ImportInkRuntimeRequest {
  readonly identity: PurposeOperationIdentity;
  readonly input: string;
  readonly legacyWriting: boolean;
  readonly timestamp: number;
  readonly type: "import-ink";
}

export interface ImportInkRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly exported: ExportSuccess;
  readonly warnings: readonly string[];
  readonly warningCodes?: readonly ObsidianInkWarningCode[];
  readonly transcript?: string;
  readonly type: "import-ink-success";
}

export interface PrepareExportGeometryRequest {
  readonly identity: PurposeOperationIdentity;
  readonly input: string | Uint8Array;
  readonly safeStaticProof?: SafeStaticProof;
  readonly type: "prepare-export-geometry";
}

export interface PrepareExportGeometrySuccess {
  readonly identity: PurposeOperationIdentity;
  readonly intervals: readonly ExportInterval[] | undefined;
  readonly type: "prepare-export-geometry-success";
}

export type DocumentRuntimeRequest =
  | DecodeClipboardRuntimeRequest
  | DocumentExportRequest
  | EncodeClipboardRuntimeRequest
  | ImportInkRuntimeRequest
  | ModelSyncRuntimeRequest
  | PlanClipboardPasteRuntimeRequest
  | PrepareExportGeometryRequest
  | PrepareScenePathsRuntimeRequest
  | UnlockRuntimeRequest
  | VerifyRuntimeRequest;

interface UnlockRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly lockedHeight: number;
  readonly outputHash: string;
  readonly requiresCanonicalRewrite: boolean;
  readonly sourceVersion: number;
  readonly snapshot: Omit<InkSnapshotV1, "elements"> & {
    readonly batchCount: number;
    readonly elementCount: number;
  };
  readonly type: "unlock-success";
}

export interface UnlockRuntimeBatch {
  readonly batchIndex: number;
  readonly derivations: readonly ElementValidationDerivation[];
  readonly elements: readonly InkElementV1[];
  readonly identity: PurposeOperationIdentity;
}

export interface DocumentRuntimeObserver {
  /** Only the hosted sender prepares the next batch. Publication always awaits the current one. */
  unlockBatch(
    batch: UnlockRuntimeBatch,
    signal: AbortSignal,
    next?: UnlockRuntimeBatch,
  ): Promise<void> | void;
  scenePaths?(batch: PreparedScenePathsRuntimeSuccess, signal: AbortSignal): Promise<void> | void;
}

export interface EncodeClipboardRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly result: ClipboardResult<ClipboardWritePayload>;
  readonly type: "clipboard-encode-success";
}

export interface DecodeClipboardRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly result: ClipboardResult<DecodedClipboard>;
  readonly type: "clipboard-decode-success";
}

export interface PlanClipboardPasteRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly result: ClipboardResult<PastePlan>;
  readonly type: "clipboard-plan-paste-success";
}

export interface ModelSyncRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly modelRevision: number;
  readonly type: "model-sync-success";
}

interface VerifyRuntimeSuccess {
  readonly identity: PurposeOperationIdentity;
  readonly persisted: VerifiedPersistedOutput;
  readonly type: "verify-output-success";
}

interface RuntimeFailure {
  readonly code: string;
  readonly identity: PurposeOperationIdentity;
  readonly retryable: boolean;
  readonly type: "runtime-failure";
}

export type DocumentRuntimeResult =
  | DecodeClipboardRuntimeSuccess
  | EncodeClipboardRuntimeSuccess
  | ExportResult
  | ImportInkRuntimeSuccess
  | ModelSyncRuntimeSuccess
  | PlanClipboardPasteRuntimeSuccess
  | PrepareExportGeometrySuccess
  | PreparedScenePathsRuntimeSuccess
  | RuntimeFailure
  | UnlockRuntimeSuccess
  | VerifyRuntimeSuccess;

export interface DocumentRuntimePort {
  retargetScenePreparation?(identity: PurposeOperationIdentity, ids: readonly string[]): void;
  cancelScenePreparation?(identity: PurposeOperationIdentity): void;
  acknowledgeExport?(identity: ExportIdentity, accepted: boolean): void;
  checkpoint?(signal: AbortSignal): Promise<void> | undefined;
  execute(
    request: DocumentRuntimeRequest,
    observer?: DocumentRuntimeObserver,
    prepare?: (context: RuntimeSliceContext) => Promise<DocumentRuntimeRequest>,
  ): Promise<DocumentRuntimeResult>;
  requestPrewarm?(): void;
  setLiveInputActive?(active: boolean): void;
  setNavigationActive?(active: boolean): void;
  setSchedulingProfile?(sliceMilliseconds: number, frameIntervalMilliseconds: number): void;
  terminate(): void;
}

export interface DocumentRuntimeServices {
  createId(): string;
}

export interface InputAwareSliceScheduler {
  checkpoint(signal: AbortSignal, priority?: "frame"): Promise<void> | undefined;
  getSliceMilliseconds?(): number;
  getSliceWorkProfile?(): RuntimeSliceWorkProfile;
  run<T>(
    operation: (signal: AbortSignal) => T | Promise<T>,
    signal: AbortSignal,
    priority?: "frame",
  ): Promise<T>;
  setLiveInputActive?(active: boolean): void;
  setSchedulingProfile?(sliceMilliseconds: number, frameIntervalMilliseconds: number): void;
}

export interface RuntimeSliceWorkProfile {
  readonly inputByteLimit: number;
  readonly nodeLimit: number;
  readonly outputByteLimit: number;
}

export interface RuntimeSliceContext {
  readonly checkpoint: () => Promise<void> | undefined;
  readonly sliceMilliseconds?: () => number;
  readonly workProfile?: RuntimeSliceWorkProfile;
  readonly signal: AbortSignal;
}

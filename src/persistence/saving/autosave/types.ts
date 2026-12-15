import type { ActiveSaveProof, ExportSuccess } from "../../worker/protocol";
import type { ExistingFilePort, MetadataGuardedFileRead, NewFilePort } from "../save-ports";
import type { InkElementV1, InkSnapshotV1, PageV1 } from "../../../domain/schema/public";
import type { DocumentRuntimePort } from "../../worker/runtime/public";
import type { ExportDelta } from "../../worker/coalesced-export";
import type { PreparedPressurePathHint } from "../../serialization/output/prepared-pressure-hints";
import type { RenderBand } from "../../../domain/commands/render-bands";
import type { VaultBase } from "../../worker/protocol";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export type AutosaveStatus =
  | "clean"
  | "conflict"
  | "debouncing"
  | "executor-failed"
  | "retryable-error"
  | "saving"
  | "verification-required"
  | "waiting-for-gesture";

export type AutosaveDelta = ExportDelta<InkElementV1, PageV1>;

export interface AutosaveClock {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, milliseconds: number): unknown;
}

export interface AutosaveSessionBaseOptions {
  readonly workScheduler: WorkScheduler;
  readonly waitForBackground?: () => Promise<void> | undefined;
  readonly beforeExistingWrite?: (expectedContent: string) => Promise<void>;
  readonly clock: AutosaveClock;
  readonly confirmed: (persistence: ConfirmedPersistence) => boolean;
  readonly statusChanged?: (status: AutosaveStatus) => void;
  readonly createFallback?: (workerEpoch: number) => DocumentRuntimePort;
  readonly createReplacement?: (workerEpoch: number) => Promise<DocumentRuntimePort>;
  readonly currentRevision: () => number;
  readonly executor: DocumentRuntimePort;
  readonly initialRevision: number;
  readonly isGestureActive: () => boolean;
  readonly outputHash: string;
  readonly requiresCanonicalRewrite?: boolean;
  readonly workerEpoch: number;
}

export interface AutosaveDocumentSource {
  currentRevision(): number;
  isGestureActive(): boolean;
  orderByBand(band: RenderBand): Readonly<Partial<Record<RenderBand, readonly string[]>>>;
  snapshot(): InkSnapshotV1;
  /** Read-only Store-owned identities for integrity hashing, never mutation or transport. */
  integritySnapshot?(): InkSnapshotV1;
  readonly ownsIntegrityElement?: (element: InkElementV1) => boolean;
  /** Optional current, Store-owned geometry already produced by the active scene. */
  preparedPressurePaths?(
    modelRevision: number,
    changedIds?: ReadonlySet<string>,
  ): Iterable<PreparedPressurePathHint>;
}

export interface ConfirmedPersistence {
  readonly outputHash: string;
  readonly path: string;
  readonly revision: number;
  readonly readBack?: MetadataGuardedFileRead;
}

export interface AutosaveObserver {
  confirmed?(persistence: ConfirmedPersistence): boolean;
  statusChanged(status: AutosaveStatus): void;
}

export interface AutosaveCoordinatorOptions {
  readonly workScheduler: WorkScheduler;
  readonly waitForBackground?: () => Promise<void> | undefined;
  readonly beforeExistingWrite?: (expectedContent: string) => Promise<void>;
  readonly clock: AutosaveClock;
  readonly confirmedBase: VaultBase;
  readonly createFallback?: (workerEpoch: number) => DocumentRuntimePort;
  readonly createReplacement?: (workerEpoch: number) => Promise<DocumentRuntimePort>;
  readonly documentSource: AutosaveDocumentSource;
  readonly executor: DocumentRuntimePort;
  readonly initialRevision: number;
  readonly observer?: AutosaveObserver;
  readonly path: string;
  readonly requiresCanonicalRewrite?: boolean;
  readonly sessionId: string;
  readonly vault: ExistingFilePort & Partial<NewFilePort>;
  readonly workerEpoch?: number;
}

export type FlushReason = "detach" | "export" | "lock" | "retry";
export type FlushOutcome =
  "clean" | "conflict" | "executor-failed" | "retryable-error" | "verification-required";
export type ExternalChangeOutcome = "conflict" | "reload-required" | "unchanged";

export interface ActiveAutosave {
  readonly previousBase: VaultBase;
  readonly proof: ActiveSaveProof;
  result: ExportSuccess | null;
}

export interface FlushWaiter {
  readonly resolve: (outcome: FlushOutcome) => void;
}
export type ConfirmedBase = Extract<VaultBase, { type: "confirmed" }>;

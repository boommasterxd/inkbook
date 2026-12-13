import type { CreatedVaultFile, CreatedVaultFileRead } from "../../vault/file-adapter";

import type {
  DocumentRuntimePort,
  DocumentRuntimeResult,
} from "../../../persistence/worker/runtime/public";
import {
  FILE_SCHEMA_LIMITS,
  type InkSnapshotV1,
  type TextElementV2,
} from "../../../domain/schema/public";
import type {
  RecoveryOperationIdentity,
  RecoveryResult,
  SessionIdentity,
  SessionOperationIdentity,
} from "../../../editor/session/session-port";
import {
  type VaultRecoveryExecutorAccess,
  runVaultRecoveryOperation,
} from "./vault-recovery-executor";
import {
  deriveDocumentIntegrityManifest,
  sameDocumentIntegrityManifest,
} from "../../../persistence/serialization/public";
import type { ExternalChangeOutcome } from "../../../persistence/saving/autosave/types";
import type { FileManager } from "obsidian";
import type { MetadataGuardedFileRead } from "../../../persistence/saving/save-ports";
import type { SafeStaticProof } from "../../../persistence/serialization/input/safe-static-proof";
import type { TrustedDocumentHeadPort } from "../../storage/trusted-document-head-ledger";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { adoptOwnedSvgOutput } from "../../../persistence/scheduling/owned-svg-output";
import { exactStringEqualScheduled } from "../../../persistence/saving/exact-string-equality";
import { runVaultRecoveryExport } from "./vault-recovery-export";

export interface RecoveryCompletionOptions {
  readonly replaceMarkdownTarget?: (
    savedPath: string,
    isCurrent: () => boolean,
  ) => boolean | Promise<boolean>;
  readonly reportSavedPath?: (savedPath: string) => void;
}

export interface VaultDocumentPersistedEvent {
  readonly documentId: string;
  readonly lockedAspectRatio: number;
  readonly outputHash: string;
  readonly revision: number;
  readonly readBack?: MetadataGuardedFileRead;
}

export interface VaultDocumentSessionHooks {
  readonly prepareTextInkBounds?: (
    documentId: string,
    snapshot: InkSnapshotV1,
    cancelled: () => boolean,
    elements: readonly TextElementV2[],
  ) => Promise<readonly TextElementV2[]>;
  readonly persisted?: (event: VaultDocumentPersistedEvent) => void;
  readonly safeStaticProof?: (documentId: string) => SafeStaticProof | undefined;
  readonly trustedHeads?: TrustedDocumentHeadPort;
}

export type SessionExternalChangeOutcome = ExternalChangeOutcome | "reloaded" | "reload-failed";

export interface RecoveryFilePort {
  createOwnedAndReadBack(
    path: string,
    content: string,
    maximumBytes: number,
  ): Promise<CreatedVaultFileRead>;
  pathExists(path: string): boolean;
}

interface SaveRecoveryCopyOptions {
  readonly completion: RecoveryCompletionOptions;
  readonly documentId: string;
  readonly executor: DocumentRuntimePort;
  readonly fileManager: Pick<FileManager, "trashFile">;
  readonly files: RecoveryFilePort;
  readonly operation: RecoveryOperationIdentity;
  readonly snapshot: InkSnapshotV1;
  readonly workScheduler: WorkScheduler;
  readonly stopped: () => boolean;
  readonly workerEpoch: number;
  readonly recoveryExecutor?: VaultRecoveryExecutorAccess;
}

export async function saveSessionRecoveryCopy(
  options: Omit<SaveRecoveryCopyOptions, "executor" | "snapshot"> & {
    readonly executor: DocumentRuntimePort | undefined;
    readonly snapshot: () => InkSnapshotV1 | undefined;
  },
): Promise<RecoveryResult> {
  const snapshot = options.snapshot();
  if (options.executor === undefined || snapshot === undefined || options.stopped()) {
    return failed(options.operation);
  }
  return saveRecoveryCopy({ ...options, executor: options.executor, snapshot });
}

async function discardRecoveryArtifact(
  fileManager: Pick<FileManager, "trashFile">,
  operation: RecoveryOperationIdentity,
  created?: CreatedVaultFile,
): Promise<RecoveryResult> {
  if (recoveryCopyIsCurrent(created)) {
    try {
      await fileManager.trashFile(created.file);
    } catch {
      // A cleanup failure must not turn an unverified artifact into a confirmed recovery.
    }
  }
  return { ...operation, status: "failed" };
}

function recoveryCopyIsCurrent(
  created: CreatedVaultFile | undefined,
  readBack?: MetadataGuardedFileRead,
): created is CreatedVaultFile {
  try {
    return created?.isCurrent() === true && readBack?.isCurrent?.() !== false;
  } catch {
    return false;
  }
}

function findAvailableRecoveryPath(
  documentId: string,
  pathExists: (path: string) => boolean,
): string {
  const stem = documentId.replace(/\.svg$/iu, "");
  for (let suffix = 1; suffix <= 100; suffix += 1) {
    const path = `${stem}-recovered-${suffix}.svg`;
    if (!pathExists(path)) {
      return path;
    }
  }
  throw new Error("No bounded recovery path is available.");
}

function recoveryVerificationIdentity(operation: RecoveryOperationIdentity, workerEpoch: number) {
  return {
    operationId: operation.operationId,
    purpose: "recovery" as const,
    sessionId: operation.sessionId,
    workerEpoch,
  };
}

export function recoveryHasStopped(
  disposed: boolean,
  current: RecoveryOperationIdentity | undefined,
  operation: RecoveryOperationIdentity,
  revision: number,
  cancelled: ReadonlySet<number>,
): boolean {
  return (
    disposed ||
    current !== operation ||
    revision !== operation.baseRevision ||
    cancelled.has(operation.operationId)
  );
}

export async function saveRecoveryCopy(options: SaveRecoveryCopyOptions): Promise<RecoveryResult> {
  const path = findAvailableRecoveryPath(options.documentId, (candidate) =>
    options.files.pathExists(candidate),
  );
  let created: CreatedVaultFile | undefined;
  try {
    const exported = await exportRecovery(options);
    if (exported === null) {
      return failed(options.operation);
    }
    const trusted = await adoptOwnedSvgOutput(exported.output, exported.outputHash, {
      workScheduler: options.workScheduler,
    });
    if (
      trusted.revision !== exported.modelRevision ||
      trusted.snapshotHash !== exported.integrityManifest.contentDigest
    ) {
      return failed(options.operation);
    }
    const output = trusted.content;
    const candidate = await options.files.createOwnedAndReadBack(
      path,
      output,
      FILE_SCHEMA_LIMITS.totalInputBytes,
    );
    const { readBack } = candidate;
    if (
      !recoveryCopyIsCurrent(candidate, readBack) ||
      !(await exactStringEqualScheduled(readBack.content, output, options.workScheduler)) ||
      !recoveryCopyIsCurrent(candidate, readBack)
    ) {
      return failed(options.operation);
    }
    created = candidate;
    if (options.stopped() || !recoveryCopyIsCurrent(created, readBack)) {
      return discard(options, created);
    }
    if (!(await verifyRecovery(options, exported, readBack.content))) {
      return discard(options, created);
    }
    return completeRecovery(options, created, readBack);
  } catch {
    return discard(options, created);
  }
}

async function exportRecovery(
  options: SaveRecoveryCopyOptions,
): Promise<Extract<DocumentRuntimeResult, { type: "export-success" }> | null> {
  return runRecovery(options, async (executor, workerEpoch) => {
    const result = await runVaultRecoveryExport(executor, {
      baseModelRevision: null,
      exportGeneration: 1,
      modelRevision: options.operation.baseRevision,
      sessionId: options.operation.sessionId,
      snapshot: options.snapshot,
      type: "export-full",
      workerEpoch,
    });
    return !options.stopped() &&
      result.type === "export-success" &&
      result.exportGeneration === 1 &&
      result.modelRevision === options.operation.baseRevision &&
      result.sessionId === options.operation.sessionId &&
      result.workerEpoch === workerEpoch &&
      sameDocumentIntegrityManifest(
        result.integrityManifest,
        deriveDocumentIntegrityManifest(options.snapshot),
      )
      ? result
      : null;
  }).then((result) => result ?? null);
}

async function verifyRecovery(
  options: SaveRecoveryCopyOptions,
  exported: Extract<DocumentRuntimeResult, { type: "export-success" }>,
  content: string,
): Promise<boolean> {
  return runRecovery(options, async (executor, workerEpoch) => {
    const verified = await executor.execute({
      identity: recoveryVerificationIdentity(options.operation, workerEpoch),
      input: content,
      type: "verify-output",
    });
    return (
      !options.stopped() &&
      verified.type === "verify-output-success" &&
      verified.identity.operationId === options.operation.operationId &&
      verified.identity.sessionId === options.operation.sessionId &&
      verified.identity.workerEpoch === workerEpoch &&
      verified.persisted.type === "confirmed" &&
      verified.persisted.outputHash === exported.outputHash &&
      verified.persisted.revision === options.operation.baseRevision
    );
  }).then((result) => result ?? false);
}

function runRecovery<Value>(
  options: SaveRecoveryCopyOptions,
  run: (executor: DocumentRuntimePort, workerEpoch: number) => Promise<Value>,
): Promise<Value | undefined> {
  return runVaultRecoveryOperation({
    access: options.recoveryExecutor ?? {
      current: () => ({ executor: options.executor, workerEpoch: options.workerEpoch }),
      recover: () => Promise.resolve(false),
    },
    run,
    stopped: options.stopped,
  });
}

async function completeRecovery(
  options: SaveRecoveryCopyOptions,
  created: CreatedVaultFile,
  readBack: MetadataGuardedFileRead,
): Promise<RecoveryResult> {
  const isCurrent = () => !options.stopped() && recoveryCopyIsCurrent(created, readBack);
  if (!isCurrent()) {
    return discard(options, created);
  }
  const savedPath = created.file.path;
  options.completion.reportSavedPath?.(savedPath);
  if (!isCurrent()) {
    return discard(options, created);
  }
  if (options.completion.replaceMarkdownTarget === undefined) {
    return { ...options.operation, savedPath, status: "confirmed" };
  }
  let replaced = false;
  try {
    replaced = await options.completion.replaceMarkdownTarget(savedPath, isCurrent);
  } catch {
    // The verified SVG is intentionally preserved when the host Markdown edit fails.
  }
  if (!isCurrent()) {
    return discard(options, created);
  }
  return {
    ...options.operation,
    savedPath,
    status: replaced ? "confirmed" : "failed",
  };
}

function failed(operation: RecoveryOperationIdentity): RecoveryResult {
  return { ...operation, status: "failed" };
}

function discard(
  options: SaveRecoveryCopyOptions,
  created?: CreatedVaultFile,
): Promise<RecoveryResult> {
  return discardRecoveryArtifact(options.fileManager, options.operation, created);
}

export function acceptsSessionOperation(
  identity: SessionIdentity,
  workerEpoch: number,
  operation: SessionOperationIdentity,
): boolean {
  return (
    operation.documentId === identity.documentId &&
    operation.sessionId === identity.sessionId &&
    operation.workerEpoch === workerEpoch
  );
}

export function acceptsRecoveryOperation(
  identity: SessionIdentity,
  revision: number,
  workerEpoch: number,
  operation: RecoveryOperationIdentity,
): boolean {
  return (
    operation.baseRevision === revision && acceptsSessionOperation(identity, workerEpoch, operation)
  );
}

export async function restoreWorkerBaseline(options: {
  readonly executor: DocumentRuntimePort;
  readonly identity: SessionIdentity;
  readonly revision: number;
  readonly snapshot: InkSnapshotV1;
  readonly workerEpoch: number;
  readonly recoveryExecutor?: VaultRecoveryExecutorAccess;
  readonly stopped?: () => boolean;
}): Promise<void> {
  try {
    await runVaultRecoveryOperation({
      access: options.recoveryExecutor ?? {
        current: () => ({ executor: options.executor, workerEpoch: options.workerEpoch }),
        recover: () => Promise.resolve(false),
      },
      stopped: options.stopped ?? (() => false),
      run: (executor, workerEpoch) =>
        runVaultRecoveryExport(executor, {
          baseModelRevision: null,
          exportGeneration: Number.MAX_SAFE_INTEGER,
          modelRevision: options.revision,
          sessionId: options.identity.sessionId,
          snapshot: options.snapshot,
          type: "export-full",
          workerEpoch,
        }),
    });
  } catch {
    // The retained dirty model remains authoritative; a later recovery must replace the session.
  }
}

async function loadRecoveryDocument<Value>(options: {
  readonly load: () => Promise<Value | undefined>;
  readonly restore: () => Promise<void>;
  readonly stopped: () => boolean;
}): Promise<Value | undefined> {
  try {
    const loaded = await options.load();
    if (loaded !== undefined && !options.stopped()) {
      return loaded;
    }
  } catch {
    // The current baseline is restored below before recovery reports failure.
  }
  await options.restore();
  return undefined;
}

export async function reloadCleanExternalChange(options: {
  readonly accepts: (operation: SessionOperationIdentity) => boolean;
  readonly baseRevision: () => number;
  readonly notify: () => Promise<ExternalChangeOutcome>;
  readonly operation?: SessionOperationIdentity;
  readonly reload: (operation: RecoveryOperationIdentity) => Promise<RecoveryResult>;
}): Promise<SessionExternalChangeOutcome> {
  const outcome = await options.notify();
  if (outcome !== "reload-required" || options.operation === undefined) {
    return outcome;
  }
  if (!options.accepts(options.operation)) {
    return "reload-failed";
  }
  const result = await options.reload({
    ...options.operation,
    baseRevision: options.baseRevision(),
  });
  return result.status === "confirmed" ? "reloaded" : "reload-failed";
}

export async function reloadExternalDocument<Value>(options: {
  readonly adopt: (loaded: Value) => void;
  readonly load: () => Promise<Value | undefined>;
  readonly releaseAutosave: () => void;
  readonly restore: () => Promise<void>;
  readonly stopped: () => boolean;
}): Promise<boolean> {
  const loaded = await loadRecoveryDocument(options);
  if (loaded === undefined) {
    return false;
  }
  options.releaseAutosave();
  options.adopt(loaded);
  return true;
}

import type { ActiveAutosave, ConfirmedBase } from "./types";
import { type AutosaveExportIntegrity, inspectIntegrityBoundExport } from "./export-integrity";
import type { ConfirmedSave, PreparedSave } from "../save-existing";
import type { ExistingFilePort, NewFilePort } from "../save-ports";
import type { ExportSuccess, VaultBase } from "../../worker/protocol";
import { persistPreparedOutput, resolveAutosaveExpectedBase } from "./save-operation";
import type { AutosavePersistedOutputVerifier } from "./persisted-output-verifier";
import { nextSafeCounter } from "../../worker/identity";
import { readGuardedFileWithinLimit } from "../bounded-file-read";

interface ActiveSaveOptions {
  readonly beforeExistingWrite: ((expectedContent: string) => Promise<void>) | undefined;
  readonly integrity: AutosaveExportIntegrity;
  readonly path: string;
  readonly vault: ExistingFilePort & Partial<NewFilePort>;
  readonly verifier: AutosavePersistedOutputVerifier;
  readonly currentRevision: () => number;
  disposed(): boolean;
  confirmed(save: ConfirmedSave): void;
  failed(error: unknown): void;
  untrusted(): Promise<void>;
  settled(): void;
}

/** Owns the vault transaction and retains its exact evidence for verification or recovery. */
export class ActiveSaveFlow {
  #active: ActiveAutosave | null = null;
  #operationId = 0;
  #settlement: Promise<void> | null = null;

  public constructor(private readonly options: ActiveSaveOptions) {}

  public get active(): ActiveAutosave | null {
    return this.#active;
  }

  public get settlement(): Promise<void> | null {
    return this.#settlement;
  }

  public activeBase(): ConfirmedBase | undefined {
    const active = this.#active;
    return active === null
      ? undefined
      : { outputHash: active.proof.outputHash, revision: active.proof.revision, type: "confirmed" };
  }

  public clear(): void {
    this.#active = null;
  }

  public retainProof(): void {
    if (this.#active !== null) {
      this.#active.result = null;
    }
  }

  public dispose(): void {
    this.retainProof();
    this.clear();
  }

  public start(prepared: ExportSuccess, previousBase: VaultBase): void {
    this.#operationId = nextSafeCounter(this.#operationId, "saveOperationId");
    this.#active = {
      previousBase: previousBase,
      proof: {
        outputHash: prepared.outputHash,
        revision: prepared.modelRevision,
        saveOperationId: this.#operationId,
      },
      result: prepared,
    };
    this.#settlement = this.#persist(this.#active);
  }
  async #persist(active: ActiveAutosave): Promise<void> {
    const { result } = active;
    if (result === null) {
      throw new Error("Active save output was already released.");
    }
    let outputTrusted = false;
    try {
      const trusted = await inspectIntegrityBoundExport(
        result,
        this.options.integrity.waitForBackground,
        this.options.integrity.workScheduler,
      );
      active.result = null;
      if (this.options.disposed()) {
        return;
      }
      outputTrusted = true;
      const prepared: Omit<PreparedSave, "expectedBase"> = {
        output: trusted.content,
        outputHash: trusted.outputHash,
        path: this.options.path,
        revision: result.modelRevision,
        ...(trusted.totalBytes === undefined ? {} : { totalBytes: trusted.totalBytes }),
      };
      const expectedBase = await resolveAutosaveExpectedBase({
        confirmedBase: active.previousBase,
        read: () => readGuardedFileWithinLimit(this.options.vault, this.options.path),
        verify: (content) =>
          this.options.verifier.verify(content, "preflight", active.previousBase),
      });
      if (this.options.disposed()) {
        return;
      }
      const confirmed = await persistPreparedOutput({
        beforeExistingWrite: this.options.beforeExistingWrite,
        expectedBase,
        prepared,
        revisionSource: {
          currentRevision: this.options.currentRevision,
          ...(this.options.integrity.waitForBackground
            ? { waitForBackground: this.options.integrity.waitForBackground }
            : {}),
        },
        vault: this.options.vault,
        verifier: {
          verify: (content, revision, hash) =>
            this.options.verifier.verifyExpected(content, revision, hash),
          verifyRead: (read, revision, hash) =>
            this.options.verifier.verifyExpected(read, revision, hash),
        },
      });
      if (this.options.disposed()) {
        return;
      }
      this.options.confirmed(confirmed);
    } catch (error) {
      active.result = null;
      if (!this.options.disposed()) {
        if (outputTrusted) {
          this.options.failed(error);
        } else {
          if (this.#active === active) {
            this.#active = null;
          }
          await this.options.untrusted();
        }
      }
    } finally {
      this.#settlement = null;
      this.options.settled();
    }
  }
}

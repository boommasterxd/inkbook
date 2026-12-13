import type * as Session from "../../../editor/session/session-port";
import * as fontState from "./session-font-resources";
import * as loader from "./vault-document-loader";
import * as modelPorts from "./vault-document-model";
import * as recovery from "./vault-document-recovery";
import * as trustedLoader from "./trusted-vault-document-loader";
import { type ActiveDocumentEditorContext, ActiveEditorHistory } from "../active-editor/history";
import type { DocumentRuntimeFactories, EditableDocumentModel } from "./document-model-port";
import { AutosaveCoordinator } from "../../../persistence/saving/autosave/public";
import type { DocumentRuntimePort } from "../../../persistence/worker/runtime/public";
import { DocumentSaveStatusSource } from "./document-save-status";
import { ElementStore } from "../../../domain/store/public";
import type { FileManager } from "obsidian";
import type { InkSnapshotV1 } from "../../../domain/schema/public";
import { InteractiveWorkPriority } from "../../../editor/session/interactive-work-priority";
import { SessionExportPreparation } from "./session-export-preparation";
import { SessionImageResources } from "./session-image-resources";
import { VaultDocumentSessionMutations } from "./vault-document-session-mutations";
import type { VaultRecoveryExecutorAccess } from "./vault-recovery-executor";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { createVaultExecutorReplacement } from "./vault-executor-replacement";
import { createVaultMigrationPreserver } from "./vault-session-migration";
import { loadTrustedDocumentForUnlock } from "./vault-document-trusted-unlock";
import { lockedDocumentAspectRatio } from "./vault-document-session-identity";
import { reloadVaultSessionDocument } from "./vault-session-recovery";
export type { DocumentRuntimeFactories, EditableDocumentModel } from "./document-model-port";
export type { ActiveDocumentEditorContext } from "../active-editor/history";
export class VaultDocumentSession implements Session.DocumentSessionPort {
  readonly #cancelled = new Set<number>();
  readonly #pendingInput = new SessionExportPreparation();
  readonly #identity: Session.SessionIdentity;
  readonly #hooks: recovery.VaultDocumentSessionHooks;
  readonly #loadDocument: ReturnType<typeof trustedLoader.createTrustedVaultDocumentLoader>;
  readonly #workScheduler: WorkScheduler;
  #autosave: AutosaveCoordinator | undefined;
  readonly #saveStatus = new DocumentSaveStatusSource();
  #confirmedRevision = 0;
  readonly #lifecycle = { disposed: false, preparingForUnload: false };
  readonly #disposedOrUnloading = () =>
    this.#lifecycle.disposed || this.#lifecycle.preparingForUnload;
  #executor: DocumentRuntimePort | undefined;
  #fallbackUsed = false;
  readonly #createReplacement: ReturnType<typeof createVaultExecutorReplacement>;
  readonly #executorFactory: ReturnType<typeof loader.createVaultSessionExecutorFactory>;
  readonly #workPriority = new InteractiveWorkPriority();
  #history: ActiveEditorHistory | undefined;
  readonly #migrationBackup = { version: undefined as number | undefined };
  #model: EditableDocumentModel | undefined;
  #page: InkSnapshotV1["page"] | undefined;
  #pendingTrustedExternalVersion: Session.PersistedDocumentIdentity | undefined;
  #recoveryOperation: Session.RecoveryOperationIdentity | undefined;
  readonly #recoveryExecutor: VaultRecoveryExecutorAccess = {
    current: () => this.#executor && { executor: this.#executor, workerEpoch: this.#workerEpoch },
    recover: async () => (await this.#autosave?.recoverWorkerExecutor(false)) === true,
  };
  #revision = 0;
  #workerEpoch = 1;
  constructor(
    private readonly fileManager: Pick<FileManager, "trashFile">,
    private readonly runtimes: DocumentRuntimeFactories,
    private readonly files: loader.VaultDocumentFilePort,
    identity: Session.SessionIdentity,
    private readonly onDispose: () => void,
    hooks: recovery.VaultDocumentSessionHooks = {},
  ) {
    this.#workScheduler = runtimes.workScheduler(identity.documentId);
    this.#identity = identity;
    this.#hooks = hooks;
    this.#executorFactory = loader.createVaultSessionExecutorFactory({
      ...identity,
      adopt: (state) =>
        ({
          executor: this.#executor,
          fallbackUsed: this.#fallbackUsed,
          workerEpoch: this.#workerEpoch,
        } = state),
      disposed: () => this.#lifecycle.disposed,
      fallbackUsed: () => this.#fallbackUsed,
      isGestureActive: () => this.#workPriority.gestureActive,
      isNavigationActive: () => this.#workPriority.navigationActive,
      runtimes,
    });
    this.#createReplacement = createVaultExecutorReplacement({
      adopt: (executor, epoch) => {
        this.#executor = executor;
        this.#workerEpoch = epoch;
      },
      disposed: () => this.#lifecycle.disposed,
      identity: this.#identity,
      fallback: this.#executorFactory.createFallback,
      fallbackUsed: () => this.#fallbackUsed,
      priority: this.#workPriority,
      runtimes: this.runtimes,
    });
    this.#loadDocument = trustedLoader.createTrustedVaultDocumentLoader({
      cancelled: (operation) =>
        this.#lifecycle.disposed || this.#cancelled.has(operation.operationId),
      documentId: identity.documentId,
      files,
      scheduler: (isCancelled) => runtimes.createStoreScheduler(identity.documentId, isCancelled),
      hooks,
    });
  }
  get documentModel(): EditableDocumentModel | undefined {
    return this.#pendingInput.unloading ? undefined : this.#model;
  }
  get currentSaveSettlement(): Promise<void> | undefined {
    return this.#autosave?.currentSaveSettlement;
  }
  get editorContext(): ActiveDocumentEditorContext | undefined {
    const history = this.#history;
    const model = this.documentModel;
    return history === undefined || model === undefined ? undefined : { history, model };
  }
  cancelOperation(operation: Session.SessionOperationIdentity): void {
    if (this.#lifecycle.disposed) {
      return;
    }
    this.#cancelled.add(operation.operationId);
  }
  dispose(): void {
    if (this.#lifecycle.disposed) {
      return;
    }
    this.#lifecycle.disposed = true;
    this.#saveStatus.dispose();
    this.#pendingInput.clear();
    this.#workPriority.dispose();
    this.#autosave?.dispose();
    this.#workScheduler.dispose();
    if (this.#autosave === undefined) {
      this.#executor?.terminate();
    }
    this.#autosave = undefined;
    this.#executor = undefined;
    this.#history?.dispose();
    this.#history = undefined;
    this.#model?.store.releasePreparedPressureGeometry();
    this.#model = undefined;
    this.#page = undefined;
    this.#pendingTrustedExternalVersion = undefined;
    this.#recoveryOperation = undefined;
    this.#cancelled.clear();
    this.onDispose();
  }
  prepareForUnload(): Promise<void> {
    return this.#pendingInput.beginUnload({
      lifecycle: this.#lifecycle,
      beforeFlush: () => {
        this.#model?.setGestureActive(false);
        this.#model?.setNavigationActive?.(false);
        this.#recoveryOperation = undefined;
        this.#cancelled.clear();
      },
      autosave: () => this.#autosave,
      dispose: () => this.dispose(),
    });
  }
  async notifyExternalChange(
    operation?: Session.SessionOperationIdentity,
  ): Promise<recovery.SessionExternalChangeOutcome | Session.ExternalChangeResult> {
    if (this.documentModel === undefined || this.#autosave === undefined) {
      return "conflict";
    }
    const outcome = await recovery.reloadCleanExternalChange({
      accepts: (candidate) =>
        recovery.acceptsSessionOperation(this.#identity, this.#workerEpoch, candidate),
      baseRevision: () => this.#revision,
      notify: () => this.#pendingInput.externalChange(this.#autosave!),
      ...(operation === undefined ? {} : { operation }),
      reload: async (reloadOperation) => {
        this.#recoveryOperation = reloadOperation;
        const result = await this.#reloadExternal(reloadOperation, false);
        if (this.#recoveryOperation === reloadOperation) {
          this.#recoveryOperation = undefined;
        }
        return result;
      },
    });
    if (this.#autosave) {
      this.#saveStatus.update(this.#autosave);
    }
    return operation !== undefined && this.#workerEpoch !== operation.workerEpoch
      ? { ...operation, outcome, workerEpoch: this.#workerEpoch }
      : outcome;
  }
  getSnapshot(): Session.DocumentSessionSnapshot {
    const autosave = this.#autosave;
    return {
      ...this.#identity,
      confirmedRevision: this.#confirmedRevision,
      dirty: this.#pendingInput.pending || (autosave?.dirty ?? false),
      persistencePending: modelPorts.isVaultPersistencePending(autosave),
      revision: this.#revision,
      workerEpoch: this.#workerEpoch,
    };
  }
  lockLatest(operation: Session.SessionOperationIdentity): Promise<Session.SaveResult> {
    return this.#pendingInput.lock(
      () => this.#autosave,
      (saved) => {
        if (saved && !this.#lifecycle.disposed) {
          this.#confirmedRevision = this.#revision;
          return { ...operation, revision: this.#revision, status: "confirmed" };
        }
        return { ...operation, revision: this.#revision, status: "failed" };
      },
    );
  }
  deferPresentationRelease(release: () => void, failed: () => void): void {
    this.#pendingInput.deferRelease(release, failed);
  }
  readonly flushForExport = (): Promise<void> =>
    this.#pendingInput.flush(() => this.#autosave, this.#lifecycle);
  async resolveRecovery(
    action: "reload-external" | "save-local-copy",
    operation: Session.RecoveryOperationIdentity,
    completion: recovery.RecoveryCompletionOptions = {},
  ): Promise<Session.RecoveryResult> {
    if (
      this.#disposedOrUnloading() ||
      !recovery.acceptsRecoveryOperation(
        this.#identity,
        this.#revision,
        this.#workerEpoch,
        operation,
      )
    ) {
      return { ...operation, status: "failed" };
    }
    if (this.#recoveryOperation !== undefined) {
      this.#cancelled.add(this.#recoveryOperation.operationId);
    }
    this.#recoveryOperation = operation;
    const result = await (action === "reload-external"
      ? this.#reloadExternal(operation, true)
      : this.#saveLocalCopy(operation, completion));
    if (this.#recoveryOperation === operation) {
      this.#recoveryOperation = undefined;
    }
    this.#cancelled.delete(operation.operationId);
    return { ...result, workerEpoch: this.#workerEpoch };
  }
  async unlock(operation: Session.SessionOperationIdentity): Promise<Session.UnlockResult> {
    if (this.#lifecycle.preparingForUnload || this.#model !== undefined) {
      return { ...operation, status: "load-error" };
    }
    const cancelled = () => this.#lifecycle.disposed || this.#cancelled.has(operation.operationId);
    try {
      const prefetchedBytes = Promise.resolve().then(() =>
        cancelled() || this.#lifecycle.preparingForUnload
          ? undefined
          : loader.readVaultDocumentBytes(this.files, this.#identity.documentId),
      );
      const executor = await this.#executorFactory.create(this.#workerEpoch, cancelled, (epoch) =>
        this.#replaceExecutor(epoch, cancelled),
      );
      if (cancelled()) {
        executor.terminate();
        return { ...operation, status: "load-error" };
      }
      let firstRead: Promise<Uint8Array | undefined> | undefined = prefetchedBytes;
      const outcome = await loadTrustedDocumentForUnlock({
        cancelled,
        consumeCancellation: cancelled,
        createFallback: this.#executorFactory.createFallback,
        createReplacement: (epoch) => this.#replaceExecutor(epoch, cancelled),
        executor,
        fallbackUsed: this.#fallbackUsed,
        load: (candidate, workerEpoch, policy) => {
          const read = firstRead;
          firstRead = undefined;
          return this.#loadDocument(operation, candidate, "unlock", workerEpoch, policy, read);
        },
        operation,
        pendingExternalVersion: this.#pendingTrustedExternalVersion,
        workerEpoch: this.#workerEpoch,
      });
      if (outcome.status === "rejected") {
        this.#pendingTrustedExternalVersion = outcome.pendingExternalVersion;
        if (this.#executor === outcome.executor) {
          this.#executor = undefined;
        }
        return outcome.result;
      }
      this.#pendingTrustedExternalVersion = undefined;
      this.#fallbackUsed = outcome.fallbackUsed;
      this.#executor = outcome.executor;
      this.#workerEpoch = outcome.workerEpoch;
      const { loaded } = outcome;
      this.#adoptLoadedDocument(loaded, outcome.executor);
      return { ...operation, workerEpoch: this.#workerEpoch, status: "active" };
    } catch {
      this.#executor?.terminate();
      this.#executor = undefined;
      return { ...operation, workerEpoch: this.#workerEpoch, status: "load-error" };
    } finally {
      this.#cancelled.delete(operation.operationId);
    }
  }
  readonly #replaceExecutor = async (epoch: number, cancelled?: () => boolean) => ({
    executor: await this.#createReplacement(epoch, cancelled),
    fallbackUsed: this.#fallbackUsed,
  });
  #adoptLoadedDocument(loaded: loader.LoadedVaultDocument, executor: DocumentRuntimePort): void {
    const { snapshot, outputHash, requiresCanonicalRewrite, store, sourceVersion } = loaded;
    const outputVersion = store.bandSize("image") > 0 ? 5 : snapshot.version;
    this.#migrationBackup.version = sourceVersion < outputVersion ? sourceVersion : undefined;
    const fonts = new fontState.SessionFontResources(snapshot);
    const images = new SessionImageResources(snapshot);
    this.#page = snapshot.page;
    this.#revision = snapshot.revision;
    this.#confirmedRevision = snapshot.revision;
    const runtime = {
      autosave: () => this.#autosave,
      disposed: this.#disposedOrUnloading,
      executor: () => this.#executor,
      revision: () => this.#revision,
      sessionId: this.#identity.sessionId,
      workerEpoch: () => this.#workerEpoch,
    };
    const clipboard = modelPorts.createVaultClipboardCoordinator({
      ...runtime,
      ensureFontResources: (resources) => model.ensureFontResources!(resources),
      now: () => this.runtimes.now(this.#identity.documentId),
    });
    const mutations = new VaultDocumentSessionMutations({
      imageResources: () => images.changes,
      acknowledgeImageResources: () => images.acknowledge(),
      prepareImageCommit: (token) => images.prepareCommit(token),
      autosave: () => this.#autosave,
      commitState: (committed) => ({ page: this.#page, revision: this.#revision } = committed),
      revision: () => this.#revision,
      setRevision: (revision) => (this.#revision = revision),
      store: () => this.#model?.store,
    });
    const scenePaths = modelPorts.createVaultSessionScenePaths(runtime);
    const scheduler = modelPorts.createVaultStoreScheduler(
      this.runtimes,
      this.#identity.documentId,
      this.#disposedOrUnloading,
    );
    const model = modelPorts.createVaultEditableModel({
      actions: {
        ...this.#pendingInput.actions(() => this.documentModel === model),
        ...fontState.createSessionResourceActions({
          fonts,
          images,
          scheduler: this.#workScheduler,
          active: () => this.#model === model && !this.#disposedOrUnloading(),
          autosave: () => this.#autosave,
          revision: () => this.#revision,
          setRevision: (revision) => (this.#revision = revision),
        }),
        getSaveStatus: this.#saveStatus.current,
        subscribeSaveStatus: this.#saveStatus.subscribe,
        prepareScenePaths: scenePaths.prepare,
        ...mutations.actions(),
        beginInteractiveOperation: () => this.#workPriority.begin(),
        waitForBackground: () => this.#workPriority.waitForBackground(),
        isGestureActive: () => this.#workPriority.gestureActive,
        ...modelPorts.createVaultElementPreparationActions({
          active: () => !this.#disposedOrUnloading(),
          replacementActive: () =>
            this.#autosave !== undefined && !this.#lifecycle.preparingForUnload,
          replacementStore: () => this.#model?.store,
          run: (operation) => this.#workPriority.run(operation),
          scheduler,
          store,
        }),
        encodeClipboard: (selectedIds) => clipboard.encode(selectedIds),
        planClipboardPaste: (candidates, invocation, previousRepeat) =>
          clipboard.planPaste(candidates, invocation, previousRepeat),
        ...modelPorts.createVaultInputActivityActions(this.#workPriority, () => this.#executor),
      },
      state: {
        fontResources: () => fonts.resources,
        imageResources: () => images.resources,
        formatVersion: () => (images.resources.length > 0 ? 5 : fonts.version),
        mutationAvailability: () =>
          this.#revision < Number.MAX_SAFE_INTEGER ? "available" : "revision-exhausted",
        page: () => modelPorts.requireVaultPage(this.#page),
        revision: () => this.#revision,
      },
      store,
    });
    this.#history?.dispose();
    this.#history = new ActiveEditorHistory(model);
    this.#model?.store.releasePreparedPressureGeometry();
    this.#model = model;
    this.#startAutosave(snapshot, outputHash, requiresCanonicalRewrite, executor, store);
  }
  #startAutosave(
    { revision, version }: Pick<InkSnapshotV1, "revision" | "version">,
    outputHash: string,
    requiresCanonicalRewrite: boolean,
    executor: DocumentRuntimePort,
    store: ElementStore,
  ): void {
    this.#autosave = modelPorts.createVaultAutosaveSession({
      workScheduler: this.#workScheduler,
      waitForBackground: () => this.#workPriority.waitForBackground(),
      beforeExistingWrite: createVaultMigrationPreserver({
        documentId: this.#identity.documentId,
        files: this.files,
        source: this.#migrationBackup,
      }),
      clock: this.runtimes.clock(this.#identity.documentId),
      confirmed: modelPorts.createConfirmedPersistenceObserver({
        active: () => !this.#disposedOrUnloading(),
        documentId: this.#identity.documentId,
        lockedAspectRatio: () => lockedDocumentAspectRatio(this.#page, store),
        persisted: this.#hooks.persisted,
      }),
      statusChanged: (status) => {
        if (this.#autosave) {
          this.#saveStatus.update({ status, dirty: this.#autosave.dirty });
        }
      },
      createReplacement: this.#createReplacement,
      currentRevision: () => this.#revision,
      executor,
      files: this.files,
      identity: this.#identity,
      initialRevision: revision,
      fontResources: () => this.#model?.fontResources ?? [],
      imageResources: () => this.#model?.imageResources ?? [],
      formatVersion: () => this.#model?.formatVersion ?? version,
      isGestureActive: () => this.#workPriority.inputActive,
      outputHash,
      requiresCanonicalRewrite,
      page: () => modelPorts.requireVaultPage(this.#page),
      store,
      workerEpoch: this.#workerEpoch,
    });
    this.#saveStatus.update(this.#autosave);
  }
  async #reloadExternal(
    operation: Session.RecoveryOperationIdentity,
    acceptExternalVersion: boolean,
  ): Promise<Session.RecoveryResult> {
    const stopped = () => this.#recoveryStopped(operation);
    const confirmed = await reloadVaultSessionDocument({
      access: this.#recoveryExecutor,
      adopt: (loaded, executor) => this.#adoptLoadedDocument(loaded, executor),
      identity: this.#identity,
      load: (executor, workerEpoch) =>
        this.#loadDocument(
          operation,
          executor,
          "recovery",
          workerEpoch,
          acceptExternalVersion ? { acceptExternalVersion: "validated-current" as const } : {},
        ),
      releaseAutosave: () => {
        const autosave = this.#autosave;
        this.#autosave = undefined;
        autosave?.dispose("preserve-executor");
      },
      snapshot: () => fontState.materializeSessionSnapshot(this.#model, this.#revision),
      restoreStopped: () => this.#lifecycle.disposed || this.#recoveryOperation !== operation,
      stopped,
    });
    return { ...operation, status: confirmed ? "confirmed" : "failed" };
  }
  async #saveLocalCopy(
    operation: Session.RecoveryOperationIdentity,
    completion: recovery.RecoveryCompletionOptions,
  ): Promise<Session.RecoveryResult> {
    if (this.#pendingInput.pending) {
      return { ...operation, status: "failed" };
    }
    return recovery.saveSessionRecoveryCopy({
      workScheduler: this.#workScheduler,
      completion,
      documentId: this.#identity.documentId,
      executor: this.#executor,
      fileManager: this.fileManager,
      files: this.files,
      operation,
      snapshot: () => fontState.materializeSessionSnapshot(this.#model, operation.baseRevision),
      stopped: () => this.#recoveryStopped(operation),
      workerEpoch: this.#workerEpoch,
      recoveryExecutor: this.#recoveryExecutor,
    });
  }
  #recoveryStopped(operation: Session.RecoveryOperationIdentity): boolean {
    return recovery.recoveryHasStopped(
      this.#lifecycle.disposed,
      this.#recoveryOperation,
      operation,
      this.#revision,
      this.#cancelled,
    );
  }
}

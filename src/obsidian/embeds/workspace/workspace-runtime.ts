import * as editor from "./workspace-runtime-editor";
import * as trustedHeadStorage from "../../storage/trusted-document-head-ledger";
import {
  type ConfirmedOutputReceiver,
  type HostWriteResolved,
  WorkspaceRuntimeLifecycle,
} from "./workspace-runtime-lifecycle";
import type { FileManager, Vault } from "obsidian";
import type { InkbookCommandAction, ObsidianEmbedActions } from "../../commands";
import type { InkbookDeviceSettingsV2, InkbookSettingsV4 } from "../../../domain/settings/types";
import {
  OwnerWindowRegistry,
  pruneOwnerWindowRegistry,
  resolveFallbackWindow,
} from "../presentation/owner-window-registry";
import {
  type PresentationAttachment,
  type PresentationSessionPort,
  presentationAttachmentKey,
} from "../presentation/presentation-port";
import { WorkspaceFeedbackRouter, type WorkspaceRuntimeHost } from "./workspace-feedback-router";
import {
  type WorkspaceLoadFeedbackCode,
  type WorkspaceMountedPresentation,
  handleWorkspaceActivationFailure,
  showWorkspaceLoadRecovery,
} from "./workspace-load-recovery";
import { type WorkspaceRuntimeSettings, workspaceEditorOpenings } from "./workspace-active-scene";
import {
  beginWorkspaceActivation,
  isCurrentPresentationActivation,
  mountWorkspaceActiveScene,
  presentationActivationReady,
} from "./workspace-runtime-scene-readiness";
import {
  clearWorkspacePresentationFeedback,
  createWorkspaceMountedPresentation,
  createWorkspacePresentationStateSetter,
  disposeWorkspaceMountedPresentations,
  releaseWorkspaceScene,
  resumeInitialWorkspacePreview,
  updateWorkspaceMountedSettings,
} from "./workspace-mounted-presentation";
import {
  showWorkspaceAttachedRecovery,
  showWorkspaceHeadlessRecovery,
} from "./workspace-recovery-actions";
import type { AttachmentIdentity } from "../../../editor/session/session-state";
import type { ColorSchemeBroadcaster } from "../../theme/color-scheme";
import type { HeadlessRecoveryNotice } from "./recovery-notice";
import type { PresentationLifecyclePort } from "../../../editor/session/session-port";
import type { SafeStaticProof } from "../../../persistence/serialization/input/safe-static-proof";
import type { VaultDocumentSessionFactory } from "../document-session/vault-document-session-factory";
import { WorkspaceDocumentStatus } from "./workspace-document-status";
import { WorkspaceEditorCoordinator } from "../../../editor/session/workspace-editor-coordinator";
import { WorkspaceRefreshProfiles } from "./workspace-refresh-profiles";
import { bindWorkspaceLockedMenu } from "./workspace-locked-menu";
import { createWorkspaceSessionFactory } from "./workspace-runtime-workers";
export class ObsidianWorkspaceRuntime implements PresentationSessionPort {
  readonly #host: WorkspaceRuntimeHost;
  readonly #coordinator: WorkspaceEditorCoordinator;
  #disposed = false;
  readonly #embedActions: ObsidianEmbedActions;
  readonly #fallbackOwnerWindow: () => Window | undefined;
  readonly #feedback: WorkspaceFeedbackRouter;
  #headlessRecovery: HeadlessRecoveryNotice | undefined;
  readonly #lifecycle: WorkspaceRuntimeLifecycle;
  readonly #ownerWindows: OwnerWindowRegistry;
  readonly #mounted = new Map<string, WorkspaceMountedPresentation>();
  readonly #setState = createWorkspacePresentationStateSetter(this.#mounted);
  readonly refreshRateProfiles: WorkspaceRefreshProfiles;
  readonly #scheme: ColorSchemeBroadcaster;
  readonly #sessions: VaultDocumentSessionFactory;
  #safeStaticProof: ((documentId: string) => SafeStaticProof | undefined) | undefined;
  readonly #settings: () => WorkspaceRuntimeSettings;
  readonly documentStatus: WorkspaceDocumentStatus;
  readonly mountLockedMenu: NonNullable<PresentationSessionPort["mountLockedMenu"]>;
  constructor(
    vault: Vault,
    fileManager: FileManager,
    scheme: ColorSchemeBroadcaster,
    settings: () => WorkspaceRuntimeSettings,
    embedActions: ObsidianEmbedActions,
    host: WorkspaceRuntimeHost,
  ) {
    this.#host = host;
    this.documentStatus = new WorkspaceDocumentStatus(host.resolveDocumentStatusPane);
    this.#embedActions = embedActions;
    this.#fallbackOwnerWindow = host.fallbackOwnerWindow;
    this.#feedback = new WorkspaceFeedbackRouter(host.manager, (documentId) =>
      this.#owningWindow(documentId),
    );
    this.#scheme = scheme;
    this.#settings = settings;
    this.refreshRateProfiles = new WorkspaceRefreshProfiles(settings().vault.refreshRatePreference);
    this.mountLockedMenu = bindWorkspaceLockedMenu(this.refreshRateProfiles, embedActions, host);
    this.#ownerWindows = new OwnerWindowRegistry((ownerWindow) =>
      this.refreshRateProfiles.isWindowAvailable(ownerWindow),
    );
    this.refreshRateProfiles.observeDefault(this.#fallbackOwnerWindow());
    const trustedHeads =
      host.deviceStorage === undefined
        ? undefined
        : new trustedHeadStorage.TrustedDocumentHeadLedger(host.deviceStorage, () =>
            this.refreshRateProfiles.workScheduler(null).checkpoint(undefined, "background"),
          );
    void trustedHeads?.ready();
    this.#lifecycle = new WorkspaceRuntimeLifecycle({
      activate: (attachment, attempt) => this.#activate(attachment, attempt),
      autoActivationCancelled: (key) => resumeInitialWorkspacePreview(this.#mounted.get(key)),
      fallbackWindow: () => this.#fallbackWindow(),
      isDisposed: () => this.#disposed,
      currentSaveSettlement: (documentId) => this.#sessions.currentSaveSettlement(documentId),
      notifyExternalChange: (documentId) => this.#coordinator.notifyExternalChange(documentId),
      presentations: () => this.#mounted.values(),
      reloadPresentation: (documentId) => this.#reloadPresentation(documentId),
      workScheduler: (ownerWindow) => this.refreshRateProfiles.workScheduler(ownerWindow),
      vault,
    });
    this.#sessions = createWorkspaceSessionFactory({
      vault,
      fileManager,
      profiles: this.refreshRateProfiles,
      fallbackWindow: this.#fallbackWindow,
      owningWindow: (documentId) => this.#owningWindow(documentId),
      hooks: {
        persisted: (event) => this.#lifecycle.handlePersisted(event),
        safeStaticProof: (documentId) => this.#safeStaticProof?.(documentId),
        ...(trustedHeads === undefined ? {} : { trustedHeads }),
      },
    });
    const presentations: PresentationLifecyclePort = {
      cancelGesture: (attachment) =>
        this.#mounted.get(presentationAttachmentKey(attachment))?.scene?.disableInput(),
      disableInput: (attachment) => {
        const mounted = this.#mounted.get(presentationAttachmentKey(attachment));
        mounted?.scene?.disableInput();
        if (mounted !== undefined) {
          mounted.savingFeedback = mounted.feedback.begin("saving");
        }
        this.#setState(attachment, "locking");
      },
      release: (attachment) => this.#releaseScene(attachment),
    };
    this.#coordinator = new WorkspaceEditorCoordinator({
      notifications: {
        attachedRecoveryRequired: (notice) => this.#showAttachedRecovery(notice),
        headlessRecoveryRequired: (notice) => this.#showHeadlessRecovery(notice.documentId),
      },
      presentations,
      sessions: this.#sessions,
    });
  }
  mount(attachment: PresentationAttachment): void {
    if (this.#disposed) {
      return;
    }
    const key = presentationAttachmentKey(attachment);
    if (this.#mounted.has(key)) {
      this.#ownerWindows.observe(attachment.documentId, attachment.root.ownerDocument.defaultView);
      this.refreshRateProfiles.acquire(
        key,
        attachment.root.ownerDocument.defaultView,
        attachment.root.ownerDocument,
      );
      return;
    }
    const mounted = createWorkspaceMountedPresentation(
      attachment,
      this.refreshRateProfiles.workScheduler(attachment.root.ownerDocument.defaultView),
      this.#host.localization,
    );
    this.#mounted.set(key, mounted);
    this.#ownerWindows.observe(attachment.documentId, attachment.root.ownerDocument.defaultView);
    this.refreshRateProfiles.acquire(
      key,
      attachment.root.ownerDocument.defaultView,
      attachment.root.ownerDocument,
    );
    attachment.root.dataset.inkbookState = "locked";
    this.#coordinator.mountAttachment(attachment);
    this.#lifecycle.continueAutoActivation(attachment);
  }
  readonly activate = (attachment: PresentationAttachment): void => this.#activate(attachment);
  #activate(attachment: PresentationAttachment, autoActivationAttempt?: number): void {
    if (this.#disposed) {
      return;
    }
    const key = presentationAttachmentKey(attachment);
    const mounted = this.#mounted.get(key);
    if (mounted === undefined) {
      return;
    }
    const activation = beginWorkspaceActivation(mounted, autoActivationAttempt);
    if (activation === undefined) {
      return;
    }
    this.documentStatus.detach(attachment);
    const loadFeedback = activation.feedback;
    const failAutoActivation = () =>
      this.#lifecycle.failAutoActivation(attachment, activation.autoActivationAttempt);
    const showLoadError = (code?: WorkspaceLoadFeedbackCode) => {
      this.#setState(attachment, "load-error", loadFeedback);
      this.#showLoadError(mounted, code);
      failAutoActivation();
    };
    this.#setState(attachment, "unlocking");
    const handle = this.#coordinator.requestActivation(attachment);
    void handle.outcome
      .then(async (outcome) => {
        if (outcome.kind !== "activated") {
          handleWorkspaceActivationFailure(outcome, {
            failAutoActivation,
            refreshPreview: (identity) =>
              this.#lifecycle.refreshPersistedPreview(attachment.documentId, identity),
            setState: (state) => this.#setState(attachment, state, loadFeedback),
            showLoadError: (code) => this.#showLoadError(mounted, code),
          });
          return;
        }
        if (outcome.phase !== "active") {
          failAutoActivation();
          this.#setState(attachment, outcome.phase, loadFeedback);
          return;
        }
        const presented = await presentationActivationReady(attachment);
        const context = this.#sessions.getEditorContext(outcome.sessionId);
        const isMounted = () => this.#mounted.get(key) === mounted;
        const isActive = () =>
          isCurrentPresentationActivation(
            this.#coordinator.getSnapshot(),
            attachment,
            outcome.sessionId,
          );
        const isActivationCurrent = () =>
          isMounted() && mounted.activation === activation && isActive();
        if (!presented || context === undefined || !isActivationCurrent()) {
          loadFeedback?.finish("immediate");
          failAutoActivation();
          return;
        }
        const settings = this.#settings();
        await mountWorkspaceActiveScene({
          localization: this.#host.localization,
          confirmEraseAll: this.#host.confirmEraseAll,
          attachment,
          backgroundSpacing: () => this.#settings().vault.pageDefaults.backgroundSpacing,
          deviceSettings: settings.device,
          editorContext: context,
          isActivationCurrent,
          embedActions: this.#embedActions,
          isCurrent: (scene) => isMounted() && mounted.scene === scene,
          keymap: this.#host.keymap,
          ...(this.#host.createPhoneSheetHost === undefined
            ? {}
            : { createPhoneSheetHost: this.#host.createPhoneSheetHost }),
          markFirstStroke: () => this.#lifecycle.markFirstStroke(attachment.documentId),
          onLock: () => this.lockActivePresentation(),
          ...workspaceEditorOpenings(this.#host),
          textFonts: this.#host.textFonts,
          scheme: attachment.root.dataset.inkbookScheme === "dark" ? "dark" : "light",
          showFeedback: (code) => this.#feedback.showInPresentation(attachment.root, code),
          workScheduler: this.refreshRateProfiles.workScheduler(
            attachment.root.ownerDocument.defaultView,
          ),
          vaultSettings: settings.vault,
          colorScheme: this.#scheme,
          mounted,
          onFailure: () => showLoadError("editor-start-failed"),
          onReady: () => {
            if (!isActive()) {
              return;
            }
            this.documentStatus.bind(attachment, context.model);
            this.#setState(attachment, "active", loadFeedback);
            // A large first scroll can arrive during the height transition.
            attachment.syncReadingScroll?.(attachment.root);
            this.#lifecycle.completeAutoActivation(attachment, activation.autoActivationAttempt);
          },
        });
      })
      .catch(() => showLoadError())
      .finally(activation.release);
  }
  detach(attachment: PresentationAttachment): void {
    const key = presentationAttachmentKey(attachment);
    this.#coordinator.detachAttachment(attachment);
    this.#releaseScene(attachment, true);
    this.#mounted.get(key)?.feedback.dispose();
    this.#mounted.delete(key);
    this.refreshRateProfiles.release(key);
    this.#lifecycle.detachAutoActivation(attachment);
    pruneOwnerWindowRegistry(
      this.#ownerWindows,
      this.#mounted.values(),
      this.#coordinator.getSnapshot().current?.documentId,
    );
    this.refreshRateProfiles.notifyOwnerWindowChanged();
  }
  hasActivePresentation(): boolean {
    return this.#coordinator.getSnapshot().current?.phase === "active";
  }
  canPrioritizeReadingPreview(): boolean {
    const { current, pending } = this.#coordinator.getSnapshot();
    return !this.#disposed && current === undefined && pending === undefined;
  }
  execute(action: InkbookCommandAction): void {
    if (action === "lock") {
      if (!this.lockActivePresentation()) {
        throw new Error("No active Inkbook presentation.");
      }
      return;
    }
    editor.executeWorkspaceSceneAction(action, this.#coordinator.getSnapshot(), this.#mounted);
  }
  isAvailable(action: InkbookCommandAction): boolean {
    if (action === "lock") {
      return this.hasActivePresentation();
    }
    const scene = editor.activeWorkspaceScene(this.#coordinator.getSnapshot(), this.#mounted);
    return scene?.isActionAvailable(action) ?? false;
  }
  readonly lockActivePresentation = (): boolean => this.#coordinator.requestLockCurrent();
  readonly getMotionPreference = () => this.#settings().device.motion;
  updateDeviceSettings(settings: InkbookDeviceSettingsV2): void {
    if (this.#disposed) {
      return;
    }
    updateWorkspaceMountedSettings(this.#mounted.values(), settings);
  }
  updateVaultSettings(settings: InkbookSettingsV4): void {
    if (this.#disposed) {
      return;
    }
    this.refreshRateProfiles.setPreference(settings.refreshRatePreference);
    for (const mounted of this.#mounted.values()) {
      mounted.scene?.updateDrawingPreferences(settings);
    }
  }
  queueAutoActivation(
    documentId: string,
    ownerWindow: Window,
    onTimeout: (retry: () => void) => void,
    dismissUndoHint?: () => void,
  ): () => void {
    return this.#lifecycle.queueAutoActivation(documentId, ownerWindow, onTimeout, dismissUndoHint);
  }
  readonly abortAutoActivation = (documentId: string): void =>
    this.#lifecycle.abortAutoActivation(documentId);
  readonly handleVaultModification = (documentId: string, resolved?: HostWriteResolved): void => {
    this.#sessions.noteVaultModification(documentId);
    this.#lifecycle.handleVaultModification(documentId, resolved);
  };
  readonly setConfirmedOutputReceiver = (receiver: ConfirmedOutputReceiver): void =>
    this.#lifecycle.setConfirmedOutputReceiver(receiver);
  readonly setSafeStaticProofProvider = (
    provider: (documentId: string) => SafeStaticProof | undefined,
  ): void => {
    this.#safeStaticProof = provider;
  };
  handleMarkdownEditorChange(sourcePath: string, pane: HTMLElement, focused = false): void {
    if (this.#disposed) {
      return;
    }
    const owned = editor.recordWorkspaceMarkdownHistory(
      this.#coordinator.getSnapshot(),
      this.#mounted,
      { sourcePath, pane },
    );
    if (owned && focused) {
      this.#coordinator.requestLockCurrent();
    }
  }
  readonly hasUnsavedChanges = (): boolean => this.#sessions.hasUnsavedChanges();
  readonly prepareStaticExport = (documentId: string): Promise<void> =>
    this.#sessions.prepareStaticExport(documentId);
  readonly prepareForQuit = (): Promise<void> => this.#sessions.prepareForUnload();
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.documentStatus.dispose();
    this.#safeStaticProof = undefined;
    this.#lifecycle.dispose();
    this.#headlessRecovery?.close();
    this.#headlessRecovery = undefined;
    const persistenceDrained = this.#sessions.prepareForUnload();
    this.#coordinator.dispose({ preparePersistence: true });
    disposeWorkspaceMountedPresentations(this.#mounted.values(), true);
    this.#mounted.clear();
    const releaseScheduling = () => {
      this.refreshRateProfiles.dispose();
      this.#ownerWindows.clear();
    };
    void persistenceDrained.then(releaseScheduling, () => undefined);
  }
  #reloadPresentation(documentId: string): void {
    const { current } = this.#coordinator.getSnapshot();
    if (current?.documentId !== documentId || current.attachment === undefined) {
      return;
    }
    const mounted = this.#mounted.get(presentationAttachmentKey(current.attachment));
    if (mounted !== undefined) {
      this.activate(mounted.attachment);
    }
  }
  #releaseScene(attachment: AttachmentIdentity, immediate = false): void {
    this.documentStatus.detach(attachment);
    const mounted = this.#mounted.get(presentationAttachmentKey(attachment));
    if (mounted === undefined) {
      return;
    }
    mounted.activation?.release();
    this.#feedback.closePresentation(mounted.attachment.root);
    const { current } = this.#coordinator.getSnapshot();
    clearWorkspacePresentationFeedback(mounted);
    releaseWorkspaceScene(mounted, {
      prepareRelease: (release, failed) =>
        this.#sessions.deferPresentationRelease(mounted.attachment.documentId, release, failed),
      waitForPreview:
        !immediate &&
        !this.#disposed &&
        (mounted.attachment.root.isConnected ||
          (current?.documentId === mounted.attachment.documentId && current.phase === "locked")),
      onLocked: () => this.#setState(attachment, "locked"),
      onFailure: () => {
        this.#setState(attachment, "load-error");
        this.#showLoadError(mounted, "editor-start-failed");
      },
    });
  }
  #showAttachedRecovery(notice: {
    readonly attachmentGeneration: number;
    readonly attachmentId: string;
    readonly documentId: string;
  }): void {
    if (this.#disposed) {
      return;
    }
    this.#headlessRecovery?.close();
    this.#headlessRecovery = undefined;
    const mounted = this.#mounted.get(presentationAttachmentKey(notice));
    if (mounted === undefined) {
      return;
    }
    this.#feedback.closePresentation(mounted.attachment.root);
    showWorkspaceAttachedRecovery({
      mounted,
      coordinator: this.#coordinator,
      embedActions: this.#embedActions,
      localization: this.#host.localization,
      setActive: () => this.#setState(mounted.attachment, "active"),
      updateSavedCopyPreview: (path) => this.#lifecycle.updateSavedCopyPreview(mounted, path),
    });
  }
  #showLoadError(
    mounted: WorkspaceMountedPresentation,
    code: WorkspaceLoadFeedbackCode = "drawing-load-failed",
  ): void {
    this.#feedback.closePresentation(mounted.attachment.root);
    showWorkspaceLoadRecovery({
      localization: this.#host.localization,
      activate: () => this.activate(mounted.attachment),
      discard: () => {
        if (!this.#coordinator.dismissLoadError()) {
          this.#coordinator.requestLockCurrent();
        }
        this.#setState(mounted.attachment, "locked");
      },
      isCurrent: () =>
        !this.#disposed &&
        this.#mounted.get(presentationAttachmentKey(mounted.attachment)) === mounted,
      mounted,
      code,
    });
  }
  #showHeadlessRecovery(documentId: string): void {
    if (this.#disposed || this.#host.openRecovery === undefined) {
      return;
    }
    this.#headlessRecovery?.close();
    this.#headlessRecovery = showWorkspaceHeadlessRecovery({
      coordinator: this.#coordinator,
      documentId,
      feedback: this.#feedback,
      openRecovery: this.#host.openRecovery,
    });
  }
  #owningWindow(documentId: string): Window {
    return this.#ownerWindows.require(documentId, this.#mounted.values(), this.#fallbackWindow);
  }
  readonly #fallbackWindow = (): Window | undefined =>
    resolveFallbackWindow(
      this.#coordinator.getSnapshot().current?.documentId,
      this.#mounted.values(),
      this.#ownerWindows,
      this.#fallbackOwnerWindow,
    );
}

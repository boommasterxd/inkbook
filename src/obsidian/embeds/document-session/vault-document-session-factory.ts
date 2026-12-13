import { type ActiveDocumentEditorContext, VaultDocumentSession } from "./vault-document-session";
import type { DocumentRuntimeFactories, EditableDocumentModel } from "./document-model-port";

import { type ObsidianFileVault, ObsidianVaultFileAdapter } from "../../vault/file-adapter";
import type { SessionFactory, SessionIdentity } from "../../../editor/session/session-port";
import { TFile, TFolder, normalizePath } from "obsidian";
import type { FileManager } from "obsidian";
import type { VaultDocumentSessionHooks } from "./vault-document-recovery";

export class VaultDocumentSessionFactory implements SessionFactory {
  readonly #runtimes: DocumentRuntimeFactories;
  readonly #files: ObsidianVaultFileAdapter;
  readonly #fileManager: Pick<FileManager, "trashFile">;
  readonly #sessions = new Map<string, VaultDocumentSession>();
  readonly #hooks: VaultDocumentSessionHooks;

  constructor(
    vault: ObsidianFileVault,
    fileManager: Pick<FileManager, "trashFile">,
    runtimes: DocumentRuntimeFactories,
    hooks: VaultDocumentSessionHooks = {},
  ) {
    this.#fileManager = fileManager;
    this.#runtimes = runtimes;
    this.#hooks = {
      ...hooks,
      persisted: (event) => {
        hooks.trustedHeads?.recordConfirmed(event);
        hooks.persisted?.(event);
      },
    };
    this.#files = new ObsidianVaultFileAdapter(
      vault,
      { file: TFile, folder: TFolder },
      normalizePath,
    );
  }

  create(identity: SessionIdentity): VaultDocumentSession {
    const session = new VaultDocumentSession(
      this.#fileManager,
      this.#runtimes,
      this.#files,
      identity,
      () => {
        if (this.#sessions.get(identity.sessionId) === session) {
          this.#sessions.delete(identity.sessionId);
        }
      },
      this.#hooks,
    );
    this.#sessions.set(identity.sessionId, session);
    return session;
  }

  getDocumentModel(sessionId: string): EditableDocumentModel | undefined {
    const model = this.#sessions.get(sessionId)?.documentModel;
    return model;
  }

  noteVaultModification(documentId: string): void {
    this.#files.noteModification(documentId);
  }
  async prepareStaticExport(documentId: string): Promise<void> {
    for (const session of this.#sessions.values()) {
      if (session.getSnapshot().documentId === documentId) {
        // oxlint-disable-next-line no-await-in-loop -- Sessions for the same document must settle their writes one at a time.
        await session.flushForExport();
      }
    }
  }
  deferPresentationRelease(documentId: string, release: () => void, failed: () => void): void {
    const session = [...this.#sessions.values()].find(
      (candidate) => candidate.getSnapshot().documentId === documentId,
    );
    if (session === undefined) {
      release();
    } else {
      session.deferPresentationRelease(release, failed);
    }
  }
  currentSaveSettlement(documentId: string): Promise<void> | undefined {
    for (const session of this.#sessions.values()) {
      if (session.getSnapshot().documentId !== documentId) {
        continue;
      }
      const settlement = session.currentSaveSettlement;
      if (settlement !== undefined) {
        return settlement;
      }
    }
    return undefined;
  }

  getEditorContext(sessionId: string): ActiveDocumentEditorContext | undefined {
    const context = this.#sessions.get(sessionId)?.editorContext;
    return context;
  }

  async notifyExternalChange(
    documentId: string,
    operation?: Parameters<VaultDocumentSession["notifyExternalChange"]>[0],
  ): ReturnType<VaultDocumentSession["notifyExternalChange"]> {
    const sessions = [...this.#sessions.values()].filter(
      (session) => session.getSnapshot().documentId === documentId,
    );
    if (sessions.length !== 1) {
      return "conflict";
    }
    return sessions[0]!.notifyExternalChange(operation);
  }

  hasUnsavedChanges(): boolean {
    return [...this.#sessions.values()].some((session) => session.getSnapshot().dirty);
  }

  async prepareForUnload(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((session) => session.prepareForUnload()));
  }
}

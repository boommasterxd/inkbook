import { type App, MarkdownView } from "obsidian";
import {
  type ExactEmbedActionTarget,
  type EmbedActionUnavailableReason as ResolutionUnavailableReason,
  type ResolvedEmbedActionReference,
  embedRemovalRange,
  removeResolvedEmbed,
  resolveEmbedActionReference,
} from "./embed-action-resolution";
import type {
  PresentationEmbedReference,
  PresentationRemoval,
} from "../embeds/presentation/presentation-port";

import { Localization } from "../../domain/localization";
import type { MotionPreference } from "../../rendering/motion/transitions";

import type { ObserveMotion } from "../runtime/effective-motion";

import type { ObsidianLinkAdapter } from "../vault/links";
import type { ObsidianManagedFileAdapter } from "../vault/managed-files";
import type { ObsidianVaultFileAdapter } from "../vault/file-adapter";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { confirmInkbookAction } from "../dialogs/action-dialog";
import { countMarkdownFileReferences } from "../embeds/markdown-file-references";
import { createObsidianCommandVaultPorts } from "./obsidian-host";
import { replacePresentationEmbedTarget } from "./embed-target-replacement";

type EmbedActionUnavailableReason =
  ResolutionUnavailableReason | "clipboard-unavailable" | "metadata-unresolved";

export type EmbedActionUnavailable = {
  readonly kind: "unavailable";
  readonly reason: EmbedActionUnavailableReason;
};

export type CopyEmbedOutcome =
  | EmbedActionUnavailable
  | { readonly error: unknown; readonly kind: "failed" }
  | { readonly kind: "copied"; readonly markdown: string };

export type OpenSvgOutcome =
  | EmbedActionUnavailable
  | { readonly error: unknown; readonly kind: "failed" }
  | { readonly kind: "opened"; readonly path: string };

export type DeleteEmbedOutcome =
  | EmbedActionUnavailable
  | { readonly kind: "cancelled"; readonly stage: "embed" | "file" }
  | { readonly kind: "deleted"; readonly fileDeleted: boolean }
  | { readonly error: unknown; readonly kind: "failed" };

export interface EmbedActionPorts {
  readonly localization?: Localization | undefined;
  readonly workScheduler?: ((ownerWindow: Window | null) => WorkScheduler) | undefined;
  readonly app: App;
  readonly files: ObsidianVaultFileAdapter;
  readonly links: ObsidianLinkAdapter;
  readonly managedFiles: ObsidianManagedFileAdapter;
  readonly readMotion?: (() => MotionPreference) | undefined;
  readonly observeMotion?: ObserveMotion | undefined;
}

export type EmbedActionTarget = ExactEmbedActionTarget;

function unavailable(reason: EmbedActionUnavailableReason): EmbedActionUnavailable {
  return { kind: "unavailable", reason };
}

function sameReference(
  current: ResolvedEmbedActionReference,
  original: ResolvedEmbedActionReference,
): boolean {
  return (
    current.filePath === original.filePath &&
    current.targetPath === original.targetPath &&
    current.ownerWindow === original.ownerWindow &&
    current.editor === original.editor &&
    current.content === original.content &&
    current.match.from === original.match.from
  );
}

export class ObsidianEmbedActions {
  readonly #app: App;
  readonly #files: ObsidianVaultFileAdapter;
  readonly #links: ObsidianLinkAdapter;
  readonly #managedFiles: ObsidianManagedFileAdapter;
  readonly #lifetime = new AbortController();
  readonly #observeMotion: ObserveMotion | undefined;
  readonly #readMotion: (() => MotionPreference) | undefined;
  readonly #workScheduler: ((ownerWindow: Window | null) => WorkScheduler) | undefined;
  readonly #localization: Localization;
  #deleting = false;
  #pendingRemoval: PresentationRemoval | undefined;

  constructor(ports: EmbedActionPorts) {
    this.#localization = ports.localization ?? new Localization();
    this.#app = ports.app;
    this.#files = ports.files;
    this.#links = ports.links;
    this.#managedFiles = ports.managedFiles;
    this.#readMotion = ports.readMotion;
    this.#observeMotion = ports.observeMotion;
    this.#workScheduler = ports.workScheduler;
  }

  async copyEmbed(target: EmbedActionTarget): Promise<CopyEmbedOutcome> {
    const reference = await this.#resolveReference(target);
    if ("kind" in reference) {
      return reference;
    }

    const { clipboard } = reference.ownerWindow.navigator;
    if (clipboard === undefined) {
      return unavailable("clipboard-unavailable");
    }
    try {
      const markdown = this.#links.generatePortableEmbed(
        reference.targetPath,
        reference.match.markdown,
      );
      await clipboard.writeText(markdown);
      return { kind: "copied", markdown };
    } catch (error: unknown) {
      return { error, kind: "failed" };
    }
  }

  async openSvg(target: PresentationEmbedReference): Promise<OpenSvgOutcome> {
    try {
      if (this.#lifetime.signal.aborted) {
        return unavailable("editor-changed");
      }
      const reference = await this.#resolveReference(target);
      if ("kind" in reference) {
        return reference;
      }
      const view = this.#app.workspace.getActiveViewOfType(MarkdownView);
      if (
        this.#lifetime.signal.aborted ||
        view?.file?.path !== reference.filePath ||
        view.containerEl.ownerDocument.defaultView !== reference.ownerWindow ||
        (reference.editor !== undefined &&
          (view.editor !== reference.editor || reference.editor.getValue() !== reference.content))
      ) {
        return unavailable("editor-changed");
      }
      let file;
      try {
        file = this.#files.resolveFile(reference.targetPath);
      } catch {
        return unavailable("document-not-found");
      }
      await this.#app.workspace.getLeaf("tab").openFile(file, { active: true });
      return { kind: "opened", path: reference.targetPath };
    } catch (error: unknown) {
      return { error, kind: "failed" };
    }
  }

  public dispose(): void {
    this.#lifetime.abort();
    this.#pendingRemoval?.reset();
  }

  async deleteEmbed(
    target: EmbedActionTarget,
    removal?: PresentationRemoval,
  ): Promise<DeleteEmbedOutcome> {
    if (this.#deleting || this.#lifetime.signal.aborted) {
      return { kind: "cancelled", stage: "embed" };
    }
    this.#deleting = true;
    this.#pendingRemoval = removal;
    try {
      const outcome = await this.#deleteEmbed(target, removal);
      if (outcome.kind !== "deleted" && outcome.kind !== "failed") {
        removal?.reset();
      }
      return outcome;
    } catch (error: unknown) {
      removal?.reset();
      throw error;
    } finally {
      this.#deleting = false;
      this.#pendingRemoval = undefined;
    }
  }

  async #deleteEmbed(
    target: EmbedActionTarget,
    removal?: PresentationRemoval,
  ): Promise<DeleteEmbedOutcome> {
    let reference = await this.#resolveReference(target);
    if ("kind" in reference) {
      return reference;
    }

    const knowledge = this.#referenceKnowledge(reference);
    if (knowledge.state === "unresolved") {
      return unavailable("metadata-unresolved");
    }
    if (!Number.isSafeInteger(knowledge.references) || knowledge.references < 1) {
      return unavailable("metadata-unresolved");
    }

    const original = reference;
    if (
      !(await confirmInkbookAction(this.#app, {
        localization: this.#localization,
        title: () => this.#localization.t("host.dialog.deleteTitle"),
        description: () =>
          this.#localization.t(
            knowledge.references === 1 ? "host.dialog.deleteSingle" : "host.dialog.deleteShared",
          ),
        confirmLabel: () => this.#localization.t("host.dialog.deleteConfirm"),
        destructive: true,
        signal: this.#lifetime.signal,
        readMotion: this.#readMotion,
        observeMotion: this.#observeMotion,
        workScheduler: this.#workScheduler,
      }))
    ) {
      return { kind: "cancelled", stage: "embed" };
    }

    const requestedFileDeletion =
      knowledge.references === 1 &&
      (await confirmInkbookAction(this.#app, {
        localization: this.#localization,
        title: () => this.#localization.t("host.dialog.trashTitle"),
        description: () =>
          this.#localization.t("host.dialog.trashDescription", { path: original.targetPath }),
        confirmLabel: () => this.#localization.t("host.dialog.trashConfirm"),
        cancelLabel: () => this.#localization.t("host.dialog.keepFile"),
        destructive: true,
        signal: this.#lifetime.signal,
        readMotion: this.#readMotion,
        observeMotion: this.#observeMotion,
        workScheduler: this.#workScheduler,
      }));
    reference = await this.#resolveReference(target);
    if ("kind" in reference) {
      return reference;
    }
    if (this.#lifetime.signal.aborted) {
      return { kind: "cancelled", stage: "file" };
    }
    if (!sameReference(reference, original)) {
      return unavailable("editor-changed");
    }
    if (removal !== undefined) {
      if (!(await removal.begin(embedRemovalRange(reference.content, reference.match)))) {
        return { kind: "cancelled", stage: "embed" };
      }
      const current = await this.#resolveAfterRemoval(target, original);
      if ("kind" in current) {
        return current;
      }
      reference = current;
    }
    const currentKnowledge = this.#referenceKnowledge(reference);
    if (currentKnowledge.state === "unresolved") {
      return unavailable("metadata-unresolved");
    }
    const deleteFile = currentKnowledge.references === 1 && requestedFileDeletion;
    const removed = await removeResolvedEmbed(
      reference,
      {
        app: this.#app,
        files: this.#files,
        links: this.#links,
      },
      removal,
    );
    if (!removed) {
      return unavailable("editor-changed");
    }

    if (!deleteFile) {
      return { fileDeleted: false, kind: "deleted" };
    }
    try {
      await this.#managedFiles.trash(reference.targetPath);
    } catch (error: unknown) {
      return { error, kind: "failed" };
    }
    return { fileDeleted: true, kind: "deleted" };
  }

  async #resolveAfterRemoval(
    target: EmbedActionTarget,
    original: ResolvedEmbedActionReference,
  ): Promise<
    | ResolvedEmbedActionReference
    | EmbedActionUnavailable
    | { readonly kind: "cancelled"; readonly stage: "embed" }
  > {
    const reference = await this.#resolveReference(target);
    if ("kind" in reference) {
      return reference;
    }
    if (this.#lifetime.signal.aborted) {
      return { kind: "cancelled", stage: "embed" };
    }
    return sameReference(reference, original) ? reference : unavailable("editor-changed");
  }

  async replaceEmbedTarget(
    reference: PresentationEmbedReference,
    savedPath: string,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    return replacePresentationEmbedTarget(
      reference,
      savedPath,
      {
        app: this.#app,
        files: this.#files,
        links: this.#links,
      },
      isCurrent,
    );
  }

  #referenceKnowledge(reference: ResolvedEmbedActionReference) {
    const count = countMarkdownFileReferences(reference.content, {
      sourcePath: reference.filePath,
      targetPath: reference.targetPath,
      resolveLinkTarget: (linkpath, sourcePath) =>
        this.#links.resolveLinkTarget(linkpath, sourcePath),
    });
    return this.#links.referenceKnowledge(reference.targetPath, {
      // An incomplete scan must never authorize optional file deletion.
      references: count.complete ? count.references : Math.max(2, count.references),
      sourcePath: reference.filePath,
    });
  }

  async #resolveReference(
    target: EmbedActionTarget,
  ): Promise<ResolvedEmbedActionReference | EmbedActionUnavailable> {
    const reference = await resolveEmbedActionReference(target, {
      app: this.#app,
      files: this.#files,
      links: this.#links,
    });
    return typeof reference === "string" ? unavailable(reference) : reference;
  }
}

export function createObsidianEmbedActions(
  app: App,
  isMetadataResolved: () => boolean,
  readMotion?: () => MotionPreference,
  workScheduler?: (ownerWindow: Window | null) => WorkScheduler,
  observeMotion?: ObserveMotion,
  localization = new Localization(),
): ObsidianEmbedActions {
  const { files, links, managedFiles } = createObsidianCommandVaultPorts(app, isMetadataResolved);
  return new ObsidianEmbedActions({
    workScheduler,
    app,
    files,
    links,
    managedFiles,
    readMotion,
    observeMotion,
    localization,
  });
}

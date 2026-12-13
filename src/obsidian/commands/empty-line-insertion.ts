import type {
  CreatedVaultFile,
  CreatedVaultFileRead,
  TrackedCreatedVaultFile,
} from "../vault/file-adapter";

import {
  type EditorMutationPort,
  type InsertedEmbedMutation,
  ObsidianEditorMutationAdapter,
} from "../vault";
import type { Editor } from "obsidian";
import { FILE_SCHEMA_LIMITS } from "../../domain/schema/constants";

interface PreparedInkbookDocument {
  readonly content: string;
  readonly path: string;
}

interface InsertionDocumentFactoryPort {
  prepare(sourcePath: string): Promise<PreparedInkbookDocument>;
  verifyCreated(content: string): Promise<boolean>;
}

interface InsertionFilePort {
  createOwnedAndReadBack(
    path: string,
    content: string,
    maximumBytes: number,
    onCreated: (created: TrackedCreatedVaultFile) => void,
  ): Promise<CreatedVaultFileRead>;
}

interface InsertionLinkPort {
  generateEmbed(filePath: string, sourcePath: string): string;
}

interface InsertionTrashPort {
  trash(filePath: string): Promise<void>;
  trashCreated(created: CreatedVaultFile): Promise<void>;
}

export interface CompletedEmptyLineInsertion {
  readonly embedMarkdown: string;
  readonly filePath: string;
  readonly line: number;
  undo(): Promise<boolean>;
}

export interface EmptyLineInsertionNotifications {
  failed(code: EmptyLineInsertionFailureCode, error: unknown): void;
  inserted(insertion: CompletedEmptyLineInsertion): void;
}

type EmptyLineInsertionFailureCode =
  | "insertion-cleanup-failed"
  | "insertion-failed"
  | "insertion-note-changed-cleaned"
  | "insertion-undo-edit-failed"
  | "insertion-undo-file-kept"
  | "insertion-undo-note-changed";

interface EmptyLineInsertionDependencies {
  readonly documents: InsertionDocumentFactoryPort;
  readonly files: InsertionFilePort;
  readonly links: InsertionLinkPort;
  readonly notifications: EmptyLineInsertionNotifications;
  readonly trash: InsertionTrashPort;
}

const BACKTICK_FENCE_OPEN = /^ {0,3}(?<fence>`{3,})[^`]*$/u;
type InsertionLines = Pick<EditorMutationPort, "getLine" | "lineCount">;
type InsertionEditor = EditorMutationPort & Pick<Editor, "getCursor">;
class InsertionActionError extends Error {
  readonly feedbackCode: EmptyLineInsertionFailureCode;

  constructor(message: string, feedbackCode: EmptyLineInsertionFailureCode) {
    super(message);
    this.name = "InsertionActionError";
    this.feedbackCode = feedbackCode;
  }
}

function notifyFailure(
  notifications: EmptyLineInsertionNotifications,
  code: EmptyLineInsertionFailureCode,
  error: unknown,
): void {
  try {
    notifications.failed(code, error);
  } catch {
    // A host notification failure must not create an unhandled action rejection.
  }
}

function isInsideFrontmatter(editor: InsertionLines, targetLine: number): boolean {
  if (targetLine === 0 || editor.getLine(0).trim() !== "---") {
    return false;
  }
  for (let line = 1; line < targetLine; line += 1) {
    const text = editor.getLine(line).trim();
    if (text === "---" || text === "...") {
      return false;
    }
  }
  return true;
}

function isInsideBacktickCodeBlock(editor: InsertionLines, targetLine: number): boolean {
  let openingLength: number | undefined;
  for (let line = 0; line < targetLine; line += 1) {
    const text = editor.getLine(line);
    if (openingLength === undefined) {
      openingLength = BACKTICK_FENCE_OPEN.exec(text)?.groups?.["fence"]?.length;
      continue;
    }
    const candidate = text.trimStart();
    const indentation = text.length - candidate.length;
    const ticks = candidate.match(/^`+/u)?.[0].length ?? 0;
    if (indentation <= 3 && ticks >= openingLength && candidate.slice(ticks).trim() === "") {
      openingLength = undefined;
    }
  }
  return openingLength !== undefined;
}

export function isEmptyInsertionLine(editor: InsertionLines, line: number): boolean {
  if (!Number.isSafeInteger(line) || line < 0 || line >= editor.lineCount()) {
    return false;
  }
  if (editor.getLine(line) !== "") {
    return false;
  }
  return !isInsideFrontmatter(editor, line) && !isInsideBacktickCodeBlock(editor, line);
}

class EmptyLineInsertionHandle implements CompletedEmptyLineInsertion {
  readonly embedMarkdown: string;
  readonly filePath: string;
  readonly line: number;
  readonly #editor: EditorMutationPort;
  readonly #notifications: EmptyLineInsertionNotifications;
  readonly #trash: InsertionTrashPort;
  readonly #mutation: InsertedEmbedMutation;
  #settled = false;

  constructor(
    editor: EditorMutationPort,
    notifications: EmptyLineInsertionNotifications,
    trash: InsertionTrashPort,
    filePath: string,
    embedMarkdown: string,
    mutation: InsertedEmbedMutation,
  ) {
    this.#editor = editor;
    this.#notifications = notifications;
    this.#trash = trash;
    this.filePath = filePath;
    this.embedMarkdown = embedMarkdown;
    this.line = mutation.line;
    this.#mutation = mutation;
  }

  async undo(): Promise<boolean> {
    if (this.#settled) {
      return false;
    }
    let removed: boolean;
    try {
      removed = new ObsidianEditorMutationAdapter(this.#editor).replaceIfUnchanged(
        this.#mutation.undo,
      );
    } catch (error: unknown) {
      notifyFailure(this.#notifications, "insertion-undo-edit-failed", error);
      return false;
    }
    if (!removed) {
      notifyFailure(
        this.#notifications,
        "insertion-undo-note-changed",
        new Error("The inserted Markdown embed is no longer unchanged."),
      );
      return false;
    }
    this.#settled = true;
    try {
      await this.#trash.trash(this.filePath);
      return true;
    } catch (error: unknown) {
      notifyFailure(this.#notifications, "insertion-undo-file-kept", error);
      return false;
    }
  }
}

export class EmptyLineInsertionController {
  readonly #dependencies: EmptyLineInsertionDependencies;
  #busy = false;

  constructor(dependencies: EmptyLineInsertionDependencies) {
    this.#dependencies = dependencies;
  }

  canInsert(editor: InsertionLines & Pick<Editor, "getCursor">, sourcePath: string): boolean {
    return this.canInsertAtLine(editor, sourcePath, editor.getCursor().line);
  }

  canInsertAtLine(editor: InsertionLines, sourcePath: string, line: number): boolean {
    return !this.#busy && sourcePath.length > 0 && isEmptyInsertionLine(editor, line);
  }

  request(editor: InsertionEditor, sourcePath: string): boolean {
    return this.requestAtLine(editor, sourcePath, editor.getCursor().line);
  }

  requestAtLine(editor: EditorMutationPort, sourcePath: string, line: number): boolean {
    if (!this.canInsertAtLine(editor, sourcePath, line)) {
      return false;
    }
    this.#busy = true;
    void this.#insert(editor, sourcePath, line)
      .then((insertion) => {
        this.#dependencies.notifications.inserted(insertion);
      })
      .catch((error: unknown) => {
        notifyFailure(
          this.#dependencies.notifications,
          error instanceof InsertionActionError ? error.feedbackCode : "insertion-failed",
          error,
        );
      })
      .finally(() => {
        this.#busy = false;
      });
    return true;
  }

  async #insert(
    editor: EditorMutationPort,
    sourcePath: string,
    line: number,
  ): Promise<CompletedEmptyLineInsertion> {
    const prepared = await this.#dependencies.documents.prepare(sourcePath);
    let created: TrackedCreatedVaultFile | undefined;
    try {
      const { readBack } = await this.#dependencies.files.createOwnedAndReadBack(
        prepared.path,
        prepared.content,
        FILE_SCHEMA_LIMITS.totalInputBytes,
        (file) => {
          created = file;
        },
      );
      const verified = await this.#dependencies.documents.verifyCreated(readBack.content);
      if (readBack.content !== prepared.content || !verified) {
        throw new Error("The created Inkbook document did not pass worker verification.");
      }
      const embedMarkdown = this.#dependencies.links.generateEmbed(prepared.path, sourcePath);
      const inserted = isEmptyInsertionLine(editor, line)
        ? new ObsidianEditorMutationAdapter(editor).insertEmbedOnEmptyLine(embedMarkdown, line)
        : undefined;
      if (!inserted) {
        throw new InsertionActionError(
          "The target Markdown line changed before insertion.",
          "insertion-note-changed-cleaned",
        );
      }
      return new EmptyLineInsertionHandle(
        editor,
        this.#dependencies.notifications,
        this.#dependencies.trash,
        prepared.path,
        embedMarkdown,
        inserted,
      );
    } catch (error: unknown) {
      if (created === undefined) {
        throw error;
      }
      try {
        await this.#dependencies.trash.trashCreated(created);
      } catch {
        throw new InsertionActionError(
          "The created handwriting file could not be moved to trash.",
          "insertion-cleanup-failed",
        );
      }
      throw error;
    } finally {
      created?.release();
    }
  }
}

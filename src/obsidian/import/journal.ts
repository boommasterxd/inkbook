import {
  INK_IMPORT_FOLDER,
  type InkImportJournal,
  type InkImportNoteRecord,
  type InkImportPatch,
  type InkImportPorts,
  type InkImportSourceRecord,
} from "./types";
import { findMarkdownInkbookEmbeds } from "../embeds/markdown-embed";
import { isObsidianInkWarningCode } from "../../persistence/import/obsidian-ink/warnings";
import { validImportDiagnostics } from "./diagnostics";

export const MAX_JOURNAL_CHARS = 16 * 1024 * 1024;

export function runFolder(id: string): string {
  if (!/^[a-z\d-]{1,100}$/iu.test(id)) {
    throw new Error("Invalid import run identifier.");
  }
  return `${INK_IMPORT_FOLDER}/${id}`;
}

export function journalPath(id: string): string {
  return `${runFolder(id)}/journal.json`;
}

export function safeImportPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 1024 &&
    !/[\0\r\n\\<>|]/u.test(value) &&
    !value.startsWith("/") &&
    !value.split("/").some((part) => part === ".." || part === "." || part === "")
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validBackupRecord(
  value: unknown,
  folder: string,
): value is Record<string, unknown> & { path: string; backupPath: string } {
  return (
    object(value) &&
    safeImportPath(value["path"]) &&
    !value["path"].startsWith(`${INK_IMPORT_FOLDER}/`) &&
    safeImportPath(value["backupPath"]) &&
    value["backupPath"].startsWith(`${folder}/`)
  );
}

function validSourceRecord(value: unknown, folder: string): value is InkImportSourceRecord {
  if (!validBackupRecord(value, folder)) {
    return false;
  }
  const target = value["targetPath"];
  return (
    /\.(?:svg|writing)$/iu.test(value.path) &&
    safeImportPath(target) &&
    target.endsWith(".svg") &&
    !target.startsWith(`${INK_IMPORT_FOLDER}/`) &&
    typeof value["hash"] === "string" &&
    typeof value["outputHash"] === "string" &&
    ["intent", "created", "conflict", "cleaned"].some((status) => value["status"] === status) &&
    (value["cleanupIntent"] === undefined || typeof value["cleanupIntent"] === "boolean") &&
    Array.isArray(value["warnings"]) &&
    value["warnings"].every((item: unknown) => typeof item === "string") &&
    (value["warningCodes"] === undefined ||
      (Array.isArray(value["warningCodes"]) &&
        value["warningCodes"].length === value["warnings"].length &&
        value["warningCodes"].every(isObsidianInkWarningCode)))
  );
}

function validNoteRecord(value: unknown, folder: string): value is InkImportNoteRecord {
  return (
    validBackupRecord(value, folder) &&
    value.path.endsWith(".md") &&
    typeof value["originalHash"] === "string" &&
    typeof value["importedHash"] === "string" &&
    ["intent", "applied", "undone", "conflict"].some((status) => value["status"] === status) &&
    Array.isArray(value["patches"]) &&
    value["patches"].length <= 10_000 &&
    value["patches"].every(validPatch) &&
    validUndoIntent(value["undoIntent"], value["patches"].length)
  );
}

function validUndoIntent(value: unknown, patchCount: number): boolean {
  return (
    value === undefined ||
    (object(value) &&
      typeof value["expectedHash"] === "string" &&
      typeof value["resultHash"] === "string" &&
      Array.isArray(value["patchIndexes"]) &&
      value["patchIndexes"].length <= patchCount &&
      value["patchIndexes"].every(
        (index: unknown) =>
          typeof index === "number" &&
          Number.isSafeInteger(index) &&
          index >= 0 &&
          index < patchCount,
      ))
  );
}

function validPatch(value: unknown): value is InkImportPatch {
  if (
    !object(value) ||
    !safeImportPath(value["sourcePath"]) ||
    typeof value["start"] !== "number" ||
    !Number.isSafeInteger(value["start"]) ||
    value["start"] < 0
  ) {
    return false;
  }
  return (
    ["before", "after", "prefix", "suffix"].every(
      (key) => typeof value[key] === "string" && value[key].length <= 8192,
    ) &&
    value["before"] !== "" &&
    ["pending", "applied", "undone", "conflict"].some((status) => value["status"] === status)
  );
}

function validJournal(value: unknown, id: string): value is InkImportJournal {
  const folder = runFolder(id);
  return (
    object(value) &&
    value["version"] === 1 &&
    value["id"] === id &&
    typeof value["createdAt"] === "string" &&
    ["running", "complete", "cancelled", "undone", "conflict"].some(
      (status) => value["status"] === status,
    ) &&
    Array.isArray(value["sources"]) &&
    value["sources"].length <= 1000 &&
    value["sources"].every((item: unknown) => validSourceRecord(item, folder)) &&
    Array.isArray(value["notes"]) &&
    value["notes"].length <= 10_000 &&
    value["notes"].every((item: unknown) => validNoteRecord(item, folder)) &&
    Array.isArray(value["issues"]) &&
    value["issues"].every((item: unknown) => typeof item === "string") &&
    validImportDiagnostics(value["issueDetails"], value["issues"].length) &&
    (value["unreadable"] === undefined || value["unreadable"] === true)
  );
}

export function parseJournal(content: string, id: string): InkImportJournal {
  if (content.length > MAX_JOURNAL_CHARS) {
    throw new Error("Import history exceeds the safe size limit.");
  }
  const value: unknown = JSON.parse(content);
  if (!validJournal(value, id)) {
    throw new Error("Import history is invalid; no vault files were changed.");
  }
  validateJournalRelations(value);
  return value;
}

function validateJournalRelations(journal: InkImportJournal): void {
  const sourcePaths = new Set<string>();
  journal.sources.forEach((source, index) => {
    const stem = source.path.replace(/\.[^./]+$/u, "");
    const suffix = source.targetPath.slice(stem.length);
    if (
      sourcePaths.has(source.path) ||
      !source.targetPath.startsWith(stem) ||
      !/^\.inkbook(?:-[1-9]\d*)?\.svg$/u.test(suffix) ||
      source.backupPath !== `${runFolder(journal.id)}/source-${index}.txt`
    ) {
      throw new Error("Import source history is inconsistent.");
    }
    sourcePaths.add(source.path);
  });
  journal.notes.forEach((note, index) => {
    if (note.backupPath !== `${runFolder(journal.id)}/note-${index}.md`) {
      throw new Error("Import note backup is invalid.");
    }
    for (const patch of note.patches) {
      const source = journal.sources.find((candidate) => candidate.path === patch.sourcePath);
      const parsed = findMarkdownInkbookEmbeds(patch.after);
      if (source === undefined || parsed.length !== 1 || parsed[0]?.markdown !== patch.after) {
        throw new Error("Import replacement history is inconsistent.");
      }
    }
  });
}

export class ImportJournalStore {
  readonly #ports: InkImportPorts;
  #saved: string | undefined;
  readonly journal: InkImportJournal;

  constructor(ports: InkImportPorts, journal: InkImportJournal, saved?: string) {
    this.#ports = ports;
    this.journal = journal;
    this.#saved = saved;
  }

  async save(): Promise<void> {
    const next = JSON.stringify(this.journal);
    if (next.length > MAX_JOURNAL_CHARS) {
      throw new Error("Import history exceeds the safe size limit.");
    }
    const path = journalPath(this.journal.id);
    if (this.#saved === undefined) {
      await this.#ports.create(path, next);
    } else if (!(await this.#ports.compareAndWrite(path, this.#saved, next))) {
      throw new Error("Import history changed externally; the operation stopped.");
    }
    if ((await this.#ports.read(path)) !== next) {
      throw new Error("Import history readback failed.");
    }
    this.#saved = next;
  }
}

export async function readJournal(ports: InkImportPorts, id: string): Promise<ImportJournalStore> {
  const content = await ports.read(journalPath(id));
  return new ImportJournalStore(ports, parseJournal(content, id), content);
}

export async function createVerified(
  ports: InkImportPorts,
  path: string,
  content: string,
): Promise<void> {
  await ports.create(path, content);
  if ((await ports.read(path)) !== content) {
    throw new Error("Import backup or output readback failed.");
  }
}

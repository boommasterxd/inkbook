import {
  INK_IMPORT_FOLDER,
  type InkImportHistoryEntry,
  type InkImportJournal,
  type InkImportPorts,
  type InkImportPreview,
  type InkImportResult,
} from "./types";
import { type ImportJournalStore, MAX_JOURNAL_CHARS, journalPath, readJournal } from "./journal";
import { applyInkImport } from "./apply";
import { cleanupInkImport } from "./cleanup";
import { reconcileJournal } from "./recovery";
import { scanInkImports } from "./scan";
import { undoInkImport } from "./undo";
import { verifyJournalEvidence } from "./journal-evidence";

function result(store: ImportJournalStore, signal?: AbortSignal): InkImportResult {
  const conflictingPaths = new Set(
    store.journal.notes.filter((note) => note.status === "conflict").map((note) => note.path),
  );
  return {
    journal: store.journal,
    imported: store.journal.sources.filter(
      (source) => source.status === "created" || source.status === "cleaned",
    ).length,
    conflicts:
      store.journal.issues.filter((issue) => {
        const separator = issue.lastIndexOf(": Undo ");
        return separator === -1 || !conflictingPaths.has(issue.slice(0, separator));
      }).length + conflictingPaths.size,
    cancelled: signal?.aborted === true || store.journal.status === "cancelled",
  };
}

export class ObsidianInkImportService {
  readonly #ports: InkImportPorts;
  #busy = false;

  constructor(ports: InkImportPorts) {
    this.#ports = ports;
  }

  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#busy) {
      throw new Error("An Ink import operation is already running.");
    }
    this.#busy = true;
    try {
      return await operation();
    } finally {
      this.#busy = false;
    }
  }

  scan(signal?: AbortSignal): Promise<InkImportPreview> {
    return this.#exclusive(() => scanInkImports(this.#ports, signal));
  }

  apply(preview: InkImportPreview, signal?: AbortSignal): Promise<InkImportResult> {
    return this.#exclusive(async () => {
      if (this.#ports.hasFile(journalPath(preview.id))) {
        const existing = await readJournal(this.#ports, preview.id);
        await reconcileJournal(this.#ports, existing, signal);
        return result(existing, signal);
      }
      return result(await applyInkImport(this.#ports, preview, signal), signal);
    });
  }

  history(signal?: AbortSignal): Promise<readonly InkImportHistoryEntry[]> {
    return this.#exclusive(async () => {
      const files = this.#ports
        .listFiles()
        .filter(
          (file) =>
            file.path.startsWith(`${INK_IMPORT_FOLDER}/`) && file.path.endsWith("/journal.json"),
        );
      if (files.length > 1000) {
        throw new Error("Import history exceeds the safe run limit.");
      }
      const journals: InkImportHistoryEntry[] = [];
      for (const file of files) {
        signal?.throwIfAborted();
        // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
        await this.#ports.workScheduler.checkpoint(signal, "background");
        const [, id] = file.path.split("/");
        if (id === undefined) {
          continue;
        }
        try {
          if (file.path !== journalPath(id)) {
            continue;
          }
          if (file.size > MAX_JOURNAL_CHARS) {
            throw new Error("Journal exceeds the safe read limit.");
          }
          // oxlint-disable-next-line no-await-in-loop -- Read and reconcile one bounded journal at a time.
          const store = await readJournal(this.#ports, id);
          // oxlint-disable-next-line no-await-in-loop -- Finish vault reconciliation before opening the next run.
          await reconcileJournal(this.#ports, store, signal);
          const { createdAt, status, sources, unreadable } = store.journal;
          journals.push({
            id,
            createdAt: createdAt.slice(0, 64),
            status,
            sourceCount: sources.length,
            ...(unreadable ? { unreadable } : {}),
          });
        } catch {
          signal?.throwIfAborted();
          journals.push({
            id,
            createdAt: "",
            status: "conflict",
            sourceCount: 0,
            unreadable: true,
          });
        }
      }
      journals.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      return journals;
    });
  }

  details(entry: InkImportHistoryEntry, signal: AbortSignal): Promise<InkImportJournal> {
    return this.#exclusive(async () => {
      signal.throwIfAborted();
      if (entry.unreadable) {
        return {
          version: 1,
          id: entry.id,
          createdAt: "",
          status: "conflict",
          unreadable: true,
          sources: [],
          notes: [],
          issues: [
            "This import history is unreadable or inconsistent. Its vault files were preserved.",
          ],
          issueDetails: [{ code: "historyUnreadable" }],
        };
      }
      const store = await readJournal(this.#ports, entry.id);
      await reconcileJournal(this.#ports, store, signal);
      return store.journal;
    });
  }

  #mutateRun(
    id: string,
    operation: typeof undoInkImport,
    signal?: AbortSignal,
  ): Promise<InkImportResult> {
    return this.#exclusive(async () => {
      const store = await readJournal(this.#ports, id);
      await reconcileJournal(this.#ports, store, signal);
      await verifyJournalEvidence(this.#ports, store.journal, signal);
      await operation(this.#ports, store, signal);
      return result(store, signal);
    });
  }

  undo(id: string, signal?: AbortSignal): Promise<InkImportResult> {
    return this.#mutateRun(id, undoInkImport, signal);
  }

  cleanup(id: string, signal?: AbortSignal): Promise<InkImportResult> {
    return this.#mutateRun(id, cleanupInkImport, signal);
  }
}

import { type ImportDiagnostic, type ImportDiagnosticCode, recordImportIssue } from "./diagnostics";
import type { InkImportPorts, InkImportSourceRecord } from "./types";
import type { ImportJournalStore } from "./journal";
import { refreshCleanupIssues } from "./cleanup-issues";

async function cleanupSource(options: {
  readonly ports: InkImportPorts;
  readonly store: ImportJournalStore;
  readonly source: InkImportSourceRecord;
  readonly signal: AbortSignal | undefined;
  readonly diagnose: (code: ImportDiagnosticCode) => void;
}): Promise<string | undefined> {
  const { ports, store, source } = options;
  const backup = await ports.read(source.backupPath);
  if (
    (await ports.hash(backup)) !== source.hash ||
    (await ports.hash(await ports.read(source.path))) !== source.hash ||
    (await ports.hash(await ports.read(source.targetPath))) !== source.outputHash
  ) {
    options.diagnose("cleanupChanged");
    return `Cleanup skipped changed source or backup: ${source.path}`;
  }
  options.signal?.throwIfAborted();
  if ((await ports.referenceState(source.path, options.signal)) !== "unreferenced") {
    options.diagnose("cleanupReferenced");
    return `Cleanup skipped referenced or unverified source: ${source.path}`;
  }
  options.signal?.throwIfAborted();
  await ports.convert(backup, {
    legacyWriting: /\.writing$/iu.test(source.path),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  options.signal?.throwIfAborted();
  source.cleanupIntent = true;
  await store.save();
  if (
    (await ports.hash(await ports.read(source.path))) !== source.hash ||
    (await ports.hash(await ports.read(source.targetPath))) !== source.outputHash ||
    (await ports.referenceState(source.path, options.signal)) !== "unreferenced"
  ) {
    delete source.cleanupIntent;
    await store.save();
    options.diagnose("cleanupRace");
    return `Cleanup source changed before removal: ${source.path}`;
  }
  options.signal?.throwIfAborted();
  if (!(await ports.trash(source.path, backup, options.signal))) {
    throw new Error("Source changed before removal.");
  }
  if (ports.hasFile(source.path)) {
    throw new Error("Source removal readback failed.");
  }
  source.status = "cleaned";
  delete source.cleanupIntent;
  await store.save();
  return undefined;
}

export async function cleanupInkImport(
  ports: InkImportPorts,
  store: ImportJournalStore,
  signal?: AbortSignal,
): Promise<void> {
  if (store.journal.status === "undone") {
    return;
  }
  const stopped = (): boolean => signal?.aborted === true;
  const imported = new Set(
    store.journal.notes.flatMap((note) =>
      note.patches.filter((patch) => patch.status === "applied").map((patch) => patch.sourcePath),
    ),
  );
  const checked = new Map<string, string | undefined>();
  const details = new Map<string, ImportDiagnostic>();
  for (const source of store.journal.sources) {
    if (stopped()) {
      break;
    }
    if (source.status !== "created" || !imported.has(source.path)) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
    await ports.workScheduler.checkpoint(signal, "background");
    if (stopped()) {
      break;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- Complete each removal against the shared journal before the next.
      const issue = await cleanupSource({
        ports,
        store,
        source,
        signal,
        diagnose: (code) => details.set(source.path, { code, path: source.path }),
      });
      checked.set(source.path, issue);
    } catch {
      signal?.throwIfAborted();
      const issue = `Cleanup read or removal failure: ${source.path}`;
      checked.set(source.path, issue);
      const diagnostic: ImportDiagnostic = { code: "cleanupFailure", path: source.path };
      details.set(source.path, diagnostic);
      recordImportIssue(store.journal, issue, diagnostic);
      // oxlint-disable-next-line no-await-in-loop -- Record this failure before another removal updates the journal.
      await store.save();
    }
  }
  refreshCleanupIssues(store.journal, checked, details);
  await store.save();
}

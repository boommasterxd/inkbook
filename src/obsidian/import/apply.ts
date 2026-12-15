import { ImportJournalStore, runFolder, safeImportPath } from "./journal";
import type {
  InkImportNoteRecord,
  InkImportPorts,
  InkImportPreview,
  InkImportReference,
  InkImportSource,
  InkImportSourceRecord,
} from "./types";
import { applyImportPatches, createImportPatch, withImportedContexts } from "./patches";
import { MAX_IMPORT_FILE_CHARS } from "./scan";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { recordImportIssue } from "./diagnostics";
import { resolveInkReferences } from "./references";

type NoteReferences = ReadonlyMap<InkImportSourceRecord, readonly InkImportReference[]>;

function issue(store: ImportJournalStore, path: string): void {
  recordImportIssue(store.journal, `Import conflict or write failure: ${path}`, {
    code: "writeConflict",
    path,
  });
}

async function referenceTargetsMatch(
  ports: InkImportPorts,
  note: string,
  record: InkImportNoteRecord,
): Promise<boolean> {
  const references = await resolveInkReferences({
    note,
    notePath: record.path,
    resolve: ports.resolveLink.bind(ports),
    scheduler: ports.workScheduler,
  });
  const sources = new Map(references.map((reference) => [reference.start, reference.sourcePath]));
  return record.patches.every((patch) => sources.get(patch.start) === patch.sourcePath);
}

async function importSource(options: {
  readonly ports: InkImportPorts;
  readonly store: ImportJournalStore;
  readonly source: InkImportSource;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const { ports, store, source, signal } = options;
  if (!safeImportPath(source.path) || !safeImportPath(source.targetPath)) {
    throw new Error("Invalid import path.");
  }
  const original = await ports.read(source.path);
  if (original.length > MAX_IMPORT_FILE_CHARS || (await ports.hash(original)) !== source.hash) {
    issue(store, source.path);
    return;
  }
  const { svg, warnings, warningCodes } = await ports.convert(original, {
    legacyWriting: source.legacyWriting,
    ...(signal === undefined ? {} : { signal }),
  });
  signal?.throwIfAborted();
  if (svg.length > MAX_IMPORT_FILE_CHARS) {
    throw new Error("Converted writing exceeds the safe size limit.");
  }
  const backupPath = `${runFolder(store.journal.id)}/source-${store.journal.sources.length}.txt`;
  await ports.createVerified(backupPath, original, signal);
  const record = {
    path: source.path,
    backupPath,
    hash: source.hash,
    targetPath: source.targetPath,
    outputHash: await ports.hash(svg),
    warnings,
    ...(warningCodes === undefined ? {} : { warningCodes }),
    status: "intent" as const,
  };
  store.journal.sources.push(record);
  await store.save();
  const saved = store.journal.sources[store.journal.sources.length - 1];
  if (saved === undefined) {
    throw new Error("Missing source write intent.");
  }
  if ((await ports.hash(await ports.read(source.path))) !== source.hash) {
    saved.status = "conflict";
    issue(store, source.path);
    await store.save();
    return;
  }
  await ports.createVerified(source.targetPath, svg, signal);
  saved.status = "created";
  await store.save();
}

async function indexNoteReferences(
  sources: readonly InkImportSource[],
  importedSources: ReadonlyMap<string, InkImportSourceRecord>,
  scheduler: WorkScheduler,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, NoteReferences>> {
  const notes = new Map<string, Map<InkImportSourceRecord, InkImportReference[]>>();
  for (const source of sources) {
    const imported = importedSources.get(source.path);
    if (imported?.status !== "created") {
      continue;
    }
    for (const reference of source.references) {
      const pause = scheduler.checkpoint(signal, "background");
      if (pause !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
        await pause;
      }
      signal?.throwIfAborted();
      const path = reference.notePath;
      let groups = notes.get(path);
      if (groups === undefined) {
        groups = new Map();
        notes.set(path, groups);
      }
      const group = groups.get(imported);
      if (group === undefined) {
        groups.set(imported, [reference]);
      } else {
        group.push(reference);
      }
    }
  }
  return notes;
}

async function sourceMatches(
  ports: InkImportPorts,
  source: InkImportSourceRecord,
): Promise<boolean> {
  return (
    (await ports.hash(await ports.read(source.path))) === source.hash &&
    (await ports.hash(await ports.read(source.targetPath))) === source.outputHash
  );
}

async function importNote(options: {
  readonly ports: InkImportPorts;
  readonly store: ImportJournalStore;
  readonly path: string;
  readonly signal: AbortSignal | undefined;
  readonly previewHash: string | undefined;
  readonly references: NoteReferences | undefined;
  readonly importedSources: ReadonlyMap<string, InkImportSourceRecord>;
}): Promise<void> {
  const { ports, store, path, previewHash, references, importedSources } = options;
  const note = await ports.read(path);
  if (note.length > MAX_IMPORT_FILE_CHARS || (await ports.hash(note)) !== previewHash) {
    issue(store, path);
    return;
  }
  if (references === undefined) {
    return;
  }
  const patches = [];
  for (const [source, sourceReferences] of references) {
    // oxlint-disable-next-line no-await-in-loop -- Check one source at a time to bound retained file content.
    if (!(await sourceMatches(ports, source))) {
      issue(store, source.path);
      continue;
    }
    patches.push(
      ...sourceReferences.map((ref) =>
        createImportPatch(ref, ports.generateEmbed(source.targetPath, path, ref.description), note),
      ),
    );
  }
  if (patches.length === 0) {
    return;
  }
  const next = applyImportPatches(note, patches);
  const backupPath = `${runFolder(store.journal.id)}/note-${store.journal.notes.length}.md`;
  await ports.createVerified(backupPath, note, options.signal);
  const record: InkImportNoteRecord = {
    path,
    backupPath,
    originalHash: previewHash,
    importedHash: await ports.hash(next),
    patches: withImportedContexts(next, patches),
    status: "intent",
  };
  store.journal.notes.push(record);
  await store.save();
  for (const sourcePath of new Set(record.patches.map((patch) => patch.sourcePath))) {
    const source = importedSources.get(sourcePath);
    // oxlint-disable-next-line no-await-in-loop -- Check one source at a time and stop at the first conflict.
    if (source === undefined || !(await sourceMatches(ports, source))) {
      record.status = "conflict";
      issue(store, sourcePath);
      // oxlint-disable-next-line no-await-in-loop -- Persist the conflict before leaving the recorded write intent.
      await store.save();
      return;
    }
  }
  if (!(await referenceTargetsMatch(ports, note, record))) {
    record.status = "conflict";
    issue(store, path);
  } else if (!(await ports.compareAndWrite(path, note, next, options.signal))) {
    record.status = "conflict";
    issue(store, path);
  } else {
    record.status = "applied";
    for (const patch of record.patches) {
      patch.status = "applied";
    }
  }
  await store.save();
}

async function importNotes(
  ports: InkImportPorts,
  store: ImportJournalStore,
  preview: InkImportPreview,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted === true) {
    return;
  }
  const importedSources = new Map(store.journal.sources.map((source) => [source.path, source]));
  let notes: ReadonlyMap<string, NoteReferences>;
  try {
    notes = await indexNoteReferences(
      preview.sources,
      importedSources,
      ports.workScheduler,
      signal,
    );
  } catch (error) {
    if (!signal?.aborted) {
      throw error;
    }
    return;
  }
  for (const [path, previewHash] of Object.entries(preview.notes)) {
    if (signal?.aborted) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
    await ports.workScheduler.checkpoint(undefined, "background");
    try {
      // oxlint-disable-next-line no-await-in-loop -- Note writes share the journal and its backup sequence.
      await importNote({
        ports,
        store,
        path,
        signal,
        previewHash,
        references: notes.get(path),
        importedSources,
      });
    } catch {
      if (signal?.aborted) {
        break;
      }
      issue(store, path);
      // oxlint-disable-next-line no-await-in-loop -- Persist this failure before the next note changes the shared journal.
      await store.save();
    }
  }
}

export async function applyInkImport(
  ports: InkImportPorts,
  preview: InkImportPreview,
  signal?: AbortSignal,
): Promise<ImportJournalStore> {
  const store = new ImportJournalStore(ports, {
    version: 1,
    id: preview.id,
    createdAt: ports.now(),
    status: "running",
    sources: [],
    notes: [],
    issues: [],
  });
  await store.save();
  for (const source of preview.sources) {
    if (signal?.aborted === true) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
    await ports.workScheduler.checkpoint(undefined, "background");
    try {
      // oxlint-disable-next-line no-await-in-loop -- Source writes share the journal and its backup sequence.
      await importSource({ ports, store, source, ...(signal === undefined ? {} : { signal }) });
    } catch {
      if (signal?.aborted) {
        break;
      }
      issue(store, source.path);
      // oxlint-disable-next-line no-await-in-loop -- Persist this failure before the next source changes the shared journal.
      await store.save();
    }
  }
  await importNotes(ports, store, preview, signal);
  store.journal.status = signal?.aborted === true ? "cancelled" : "complete";
  await store.save();
  return store;
}

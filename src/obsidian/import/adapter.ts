import { type App, TFile, TFolder, normalizePath } from "obsidian";
import { INK_IMPORT_FOLDER, type InkImportFile, type InkImportPorts } from "./types";
import { currentImportNote, importNoteViews, writeOpenImportNote } from "./editor-write";
import { FILE_SCHEMA_LIMITS } from "../../domain/schema/constants";
import { ObsidianLinkAdapter } from "../vault/links";
import { ObsidianManagedFileAdapter } from "../vault/managed-files";
import { ObsidianVaultFileAdapter } from "../vault/file-adapter";
import { ObsidianVaultFolderAdapter } from "../vault/folder-adapter";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { createImportTrash } from "./safe-trash";
import { inkImportReferenceState } from "./reference-state";
import { normalizeVaultPath } from "../vault/boundary";
import { sha256TextChunked } from "../../persistence/serialization/sha256";

export function createObsidianInkImportPorts(options: {
  readonly app: App;
  readonly workScheduler: WorkScheduler;
  readonly convert: InkImportPorts["convert"];
  readonly createRunId: () => string;
}): InkImportPorts {
  const { app, workScheduler } = options;
  const files = new ObsidianVaultFileAdapter(
    app.vault,
    { file: TFile, folder: TFolder },
    normalizePath,
  );
  const folders = new ObsidianVaultFolderAdapter(app.vault, TFolder, normalizePath);
  const managed = new ObsidianManagedFileAdapter(app.fileManager, files, normalizePath);
  const links = new ObsidianLinkAdapter({
    classes: { file: TFile, folder: TFolder },
    fileManager: app.fileManager,
    files,
    metadataCache: app.metadataCache,
    normalizePath,
    resolution: { isResolved: () => false },
  });
  const ports: InkImportPorts = {
    workScheduler,
    ...importInventory(app),
    read: async (path) => {
      const normalized = normalizeVaultPath(path, normalizePath);
      const current = /\.md$/iu.test(normalized) ? currentImportNote(app, normalized) : undefined;
      return current ?? files.read(normalized);
    },
    createVerified: async (path, content, signal) => {
      await ensureParents(path, folders);
      signal?.throwIfAborted();
      const created = await files.createOwnedAndReadBack(
        path,
        content,
        FILE_SCHEMA_LIMITS.totalInputBytes,
      );
      if (created.readBack.content !== content || !created.isCurrent()) {
        throw new Error("Import write verification failed.");
      }
    },
    compareAndWrite: async (path, expected, content, signal) => {
      signal?.throwIfAborted();
      const verified = async () =>
        (await files.read(path)) === content &&
        (!/\.md$/iu.test(path) || (currentImportNote(app, path) ?? content) === content);
      if (/\.md$/iu.test(path)) {
        const result = await writeOpenImportNote({
          app,
          path,
          expected,
          next: content,
          signal,
          workScheduler,
        });
        if (result !== undefined) {
          return result && verified();
        }
      }
      let applied = false;
      const processed = await files.process(path, (current) => {
        signal?.throwIfAborted();
        if (current !== expected) {
          return current;
        }
        if (/\.md$/iu.test(path) && importNoteViews(app, path).length > 0) {
          return current;
        }
        applied = true;
        return content;
      });
      return applied && processed === content && verified();
    },
    trash: createImportTrash(app, files, managed),
    resolveLink: (link, notePath) => {
      try {
        const file = app.metadataCache.getFirstLinkpathDest(
          link,
          normalizeVaultPath(notePath, normalizePath),
        );
        return file instanceof TFile ? normalizeVaultPath(file.path, normalizePath) : undefined;
      } catch {
        return undefined;
      }
    },
    generateEmbed: (path, notePath, description) =>
      links.generateEmbed(path, notePath, description),
    hash: (content) => sha256TextChunked(content, () => workScheduler.checkpoint()),
    convert: options.convert,
    createRunId: options.createRunId,
    now: () => new Date().toISOString(),
    referenceState: (path, signal) => inkImportReferenceState(ports, path, signal),
  };
  return ports;
}

async function ensureParents(path: string, folders: ObsidianVaultFolderAdapter): Promise<void> {
  const normalized = normalizeVaultPath(path, normalizePath);
  const parts = normalized.split("/");
  for (let index = 1; index < parts.length; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each folder requires the previous parent to exist.
    await folders.createFolder(parts.slice(0, index).join("/"));
  }
}

function* markdownFiles(app: App): Iterable<InkImportFile> {
  for (const file of app.vault.getMarkdownFiles()) {
    yield { path: file.path, size: file.stat.size };
  }
}

function* importJournals(app: App): Iterable<InkImportFile> {
  const folder = app.vault.getFolderByPath(INK_IMPORT_FOLDER);
  for (const child of folder?.children ?? []) {
    if (child instanceof TFolder) {
      const file = app.vault.getFileByPath(`${child.path}/journal.json`);
      if (file) {
        yield { path: file.path, size: file.stat.size };
      }
    }
  }
}

function importInventory(
  app: App,
): Pick<InkImportPorts, "hasFile" | "fileSize" | "markdownFiles" | "journals" | "listFiles"> {
  return {
    hasFile: (path) => app.vault.getFileByPath(normalizeVaultPath(path, normalizePath)) !== null,
    fileSize: (path) => app.vault.getFileByPath(normalizeVaultPath(path, normalizePath))?.stat.size,
    markdownFiles: () => markdownFiles(app),
    journals: () => importJournals(app),
    listFiles: () =>
      app.vault.getFiles().map((file) => ({ path: file.path, size: file.stat.size })),
  };
}

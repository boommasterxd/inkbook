import type { InkImportJournal, InkImportNoteRecord, InkImportPorts } from "./types";
import { applyImportPatches, withImportedContexts } from "./patches";
import { InkImportNoteBackupError } from "./note-backup-error";
import { MAX_IMPORT_FILE_CHARS } from "./scan";
import { findInkCandidates } from "./references";
import { findMarkdownInkbookEmbeds } from "../embeds/markdown-embed";

function relativePath(path: string, notePath: string): string {
  const parts = notePath.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

interface EvidenceLinks {
  readonly hasFile: InkImportPorts["hasFile"];
  readonly resolve: InkImportPorts["resolveLink"];
}

function matchesSource(
  link: string,
  path: string,
  note: string,
  links: EvidenceLinks,
  unchangedOriginal = false,
): boolean {
  const resolved = links.resolve(link, note);
  if (!unchangedOriginal && resolved !== undefined && links.hasFile(path)) {
    return resolved === path;
  }
  return (
    link === path ||
    relativePath(link, note) === path ||
    (!link.includes("/") && path.split("/").pop() === link)
  );
}

async function hasUnchangedOriginal(
  ports: InkImportPorts,
  note: InkImportNoteRecord,
): Promise<boolean> {
  try {
    const current = await ports.read(note.path);
    return (
      current.length <= MAX_IMPORT_FILE_CHARS && (await ports.hash(current)) === note.originalHash
    );
  } catch {
    return false;
  }
}

export async function verifyJournalEvidence(
  ports: InkImportPorts,
  journal: InkImportJournal,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const sources = new Map(journal.sources.map((source) => [source.path, source]));
  const links: EvidenceLinks = {
    hasFile: ports.hasFile.bind(ports),
    resolve: ports.resolveLink.bind(ports),
  };
  for (const note of journal.notes) {
    // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
    await ports.workScheduler.checkpoint(signal, "background");
    let original: string;
    try {
      // oxlint-disable-next-line no-await-in-loop -- Retain one original note and its derived evidence at a time.
      original = await ports.read(note.backupPath);
    } catch {
      throw new InkImportNoteBackupError(note.path, note.backupPath, "unavailable");
    }
    if (
      original.length > MAX_IMPORT_FILE_CHARS ||
      // oxlint-disable-next-line no-await-in-loop -- Reject this backup before reading further note evidence.
      (await ports.hash(original)) !== note.originalHash
    ) {
      throw new InkImportNoteBackupError(note.path, note.backupPath, "changed");
    }
    // oxlint-disable-next-line no-await-in-loop -- Resolve the current note only while validating its backup.
    const unchangedOriginal = await hasUnchangedOriginal(ports, note);
    for (const patch of note.patches) {
      signal?.throwIfAborted();
      const source = sources.get(patch.sourcePath);
      // oxlint-disable-next-line no-await-in-loop -- Reuse one scheduler slice and reject at the first invalid patch.
      const candidates = await findInkCandidates(patch.before, ports.workScheduler, signal);
      const [candidate] = candidates;
      if (
        source === undefined ||
        candidates.length !== 1 ||
        candidate === undefined ||
        candidate.start !== 0 ||
        candidate.original !== patch.before ||
        !matchesSource(candidate.link, source.path, note.path, links, unchangedOriginal)
      ) {
        throw new Error("The journal does not describe an original writing reference.");
      }
      const [after] = findMarkdownInkbookEmbeds(patch.after);
      if (
        after === undefined ||
        !matchesSource(after.linkpath, source.targetPath, note.path, links)
      ) {
        throw new Error("The journal replacement changed; recovery stopped.");
      }
    }
    const imported = applyImportPatches(original, note.patches);
    // oxlint-disable-next-line no-await-in-loop -- Verify this reconstructed note before retaining another.
    if ((await ports.hash(imported)) !== note.importedHash) {
      throw new Error("The imported note evidence is inconsistent.");
    }
    const contexts = withImportedContexts(imported, note.patches);
    if (
      contexts.some(
        (context, index) =>
          context.prefix !== note.patches[index]?.prefix ||
          context.suffix !== note.patches[index]?.suffix,
      )
    ) {
      throw new Error("The import replacement context is inconsistent.");
    }
  }
}

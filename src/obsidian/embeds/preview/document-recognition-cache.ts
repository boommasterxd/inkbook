import type { LoadedPreviewSvg, PreviewContentIdentity } from "./safe-preview-svg";
import type { TFile } from "obsidian";

const MAXIMUM_RECOGNITION_CACHE_ENTRIES = 256;
const MAXIMUM_RECOGNITION_MARKUP_CODE_UNITS = 32 * 1024 * 1024;
interface RecognitionEntry {
  readonly file: TFile;
  readonly origin?: "recognized" | "confirmed";
  readonly signature: string;
  readonly value: false | LoadedPreviewSvg;
}

export function fileSignature(file: TFile): string {
  return `${String(file.stat.ctime)}:${String(file.stat.mtime)}:${String(file.stat.size)}`;
}

export function isCurrentPreview(entry: RecognitionEntry, file: TFile, signature: string): boolean {
  return entry.file === file && entry.signature === signature;
}

/** Retain bounded markup and record which file signatures passed preview validation. */
export class DocumentRecognitionCache {
  readonly #entries = new Map<string, RecognitionEntry>();
  readonly validated = new WeakMap<
    TFile,
    { signature: string; identity: PreviewContentIdentity }
  >();
  #markupCodeUnits = 0;

  get(documentId: string): RecognitionEntry | undefined {
    return this.#entries.get(documentId);
  }

  clear(): void {
    this.#markupCodeUnits = 0;
    this.#entries.clear();
  }

  touch(documentId: string, entry: RecognitionEntry): void {
    this.#entries.delete(documentId);
    this.#entries.set(documentId, entry);
  }

  store(documentId: string, entry: RecognitionEntry): void {
    const { file, signature, value } = entry;
    this.delete(documentId);
    this.#entries.set(documentId, entry);
    if (value === false) {
      this.validated.delete(file);
    } else {
      this.validated.set(file, { signature, identity: value.contentIdentity });
      this.#markupCodeUnits += value.safeSvg.length;
    }
    this.#evictOverflow();
  }

  #evictOverflow(): void {
    while (
      this.#entries.size > MAXIMUM_RECOGNITION_CACHE_ENTRIES ||
      (this.#entries.size > 1 && this.#markupCodeUnits > MAXIMUM_RECOGNITION_MARKUP_CODE_UNITS)
    ) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        return;
      }
      this.delete(oldest);
    }
  }

  delete(documentId: string): boolean {
    const entry = this.#entries.get(documentId);
    if (entry === undefined) {
      return false;
    }
    this.#markupCodeUnits -= entry.value === false ? 0 : entry.value.safeSvg.length;
    return this.#entries.delete(documentId);
  }
}

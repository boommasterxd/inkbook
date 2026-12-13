import type { FileManager, MetadataCache, TFile } from "obsidian";

import type { ObsidianFileClasses, ObsidianVaultFileAdapter } from "./file-adapter";

import { type PathNormalizer, normalizeSourcePath, normalizeVaultPath } from "./boundary";
import {
  findMarkdownInkbookEmbeds,
  markdownInkbookEmbedDisplayText,
} from "../embeds/markdown-embed";

type ReferenceKnowledge =
  { readonly state: "unresolved" } | { readonly state: "resolved"; readonly references: number };

export interface MetadataResolutionPort {
  isResolved(): boolean;
}

export interface CurrentSourceReferenceCount {
  readonly references: number;
  readonly sourcePath: string;
}

interface ObsidianSvgLinkResolution {
  readonly fileClass: ObsidianFileClasses["file"];
  readonly metadataCache: Pick<MetadataCache, "getFirstLinkpathDest">;
  readonly normalizePath: PathNormalizer;
  readonly resolveFile: (path: string) => TFile | null;
}

export function resolveObsidianSvgLink(
  linkpath: string,
  sourcePath: string,
  ports: ObsidianSvgLinkResolution,
): TFile | null {
  try {
    const path = linkpath.trim();
    if (path.length === 0 || path.includes("\0") || /^(?:[\\/]|[a-z][a-z\d+.-]*:)/iu.test(path)) {
      return null;
    }
    const source = normalizeSourcePath(sourcePath, ports.normalizePath);
    const file = ports.metadataCache.getFirstLinkpathDest(ports.normalizePath(path), source);
    if (!(file instanceof ports.fileClass) || !/\.svg$/iu.test(file.path)) {
      return null;
    }
    const normalized = normalizeVaultPath(file.path, ports.normalizePath);
    return normalized === file.path && ports.resolveFile(normalized) === file ? file : null;
  } catch {
    return null;
  }
}

function isCompleteMarkdownLink(value: string): boolean {
  if (value.includes("\n") || value.includes("\r")) {
    return false;
  }
  return (
    (value.startsWith("[[") && value.endsWith("]]")) ||
    (value.startsWith("[") && value.includes("](") && value.endsWith(")"))
  );
}

function portableEmbed(filePath: string, markdown: string): string {
  const [original, extra] = findMarkdownInkbookEmbeds(markdown);
  if (original?.markdown !== markdown || extra !== undefined) {
    throw new Error("The copied embed is not one complete reference.");
  }
  const display = markdownInkbookEmbedDisplayText(original);
  // A clipboard target has no source note; host-preferred relative or shortest links can retarget it.
  const wiki = markdown.startsWith("![[") && !/[#|\]\r\n]/u.test(filePath);
  const encodedPath = encodeURI(filePath).replace(
    /[?#()[\]&']/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const copied = wiki
    ? `![[${filePath}${display === undefined ? "" : `|${display}`}]]`
    : `![${display ?? ""}](${encodedPath})`;
  const [parsed, duplicate] = findMarkdownInkbookEmbeds(copied);
  if (
    parsed?.markdown !== copied ||
    duplicate !== undefined ||
    parsed.linkpath !== filePath ||
    parsed.description !== original.description ||
    parsed.width !== original.width
  ) {
    throw new Error("The copied embed cannot preserve its target and presentation.");
  }
  return copied;
}

export class ObsidianLinkAdapter {
  readonly #classes: ObsidianFileClasses;
  readonly #fileManager: FileManager;
  readonly #files: ObsidianVaultFileAdapter;
  readonly #metadataCache: MetadataCache;
  readonly #normalizePath: PathNormalizer;
  readonly #resolution: MetadataResolutionPort;

  constructor(options: {
    readonly classes: ObsidianFileClasses;
    readonly fileManager: FileManager;
    readonly files: ObsidianVaultFileAdapter;
    readonly metadataCache: MetadataCache;
    readonly normalizePath: PathNormalizer;
    readonly resolution: MetadataResolutionPort;
  }) {
    this.#classes = options.classes;
    this.#fileManager = options.fileManager;
    this.#files = options.files;
    this.#metadataCache = options.metadataCache;
    this.#normalizePath = options.normalizePath;
    this.#resolution = options.resolution;
  }

  generateEmbed(filePath: string, sourcePath: string, description?: string): string {
    const file = this.#files.resolveFile(filePath);
    const source = normalizeSourcePath(sourcePath, this.#normalizePath);
    const link =
      description === undefined
        ? this.#fileManager.generateMarkdownLink(file, source)
        : this.#fileManager.generateMarkdownLink(file, source, undefined, description);
    if (!isCompleteMarkdownLink(link)) {
      throw new Error("Obsidian generated an incomplete Markdown link.");
    }
    const markdown = `!${link}`;
    const [embed, extra] = findMarkdownInkbookEmbeds(markdown);
    if (embed?.markdown !== markdown || extra !== undefined) {
      throw new Error("Obsidian generated an unsupported native image link.");
    }
    return markdown;
  }

  resolveLinkTarget(linkpath: string, sourcePath: string): TFile | null {
    return resolveObsidianSvgLink(linkpath, sourcePath, {
      fileClass: this.#classes.file,
      metadataCache: this.#metadataCache,
      normalizePath: this.#normalizePath,
      resolveFile: (path) => this.#files.resolveFile(path),
    });
  }

  generatePortableEmbed(filePath: string, markdown: string): string {
    return portableEmbed(this.#files.resolveFile(filePath).path, markdown);
  }

  referenceKnowledge(
    filePath: string,
    currentSource?: CurrentSourceReferenceCount,
  ): ReferenceKnowledge {
    if (!this.#resolution.isResolved()) {
      return { state: "unresolved" };
    }
    let target: string;
    try {
      target = normalizeVaultPath(filePath, this.#normalizePath);
      this.#files.resolveFile(target);
    } catch {
      return { state: "unresolved" };
    }

    let normalizedSource: string | undefined;
    let references = 0;
    if (currentSource !== undefined) {
      if (!Number.isSafeInteger(currentSource.references) || currentSource.references < 0) {
        return { state: "unresolved" };
      }
      normalizedSource = normalizeSourcePath(currentSource.sourcePath, this.#normalizePath);
      ({ references } = currentSource);
    }
    for (const [sourcePath, destinations] of Object.entries(this.#metadataCache.resolvedLinks)) {
      if (sourcePath === normalizedSource) {
        continue;
      }
      const count = destinations[target];
      if (count === undefined) {
        continue;
      }
      if (!Number.isSafeInteger(count) || count < 0) {
        return { state: "unresolved" };
      }
      references += count;
      if (!Number.isSafeInteger(references)) {
        return { state: "unresolved" };
      }
    }
    return { state: "resolved", references };
  }
}

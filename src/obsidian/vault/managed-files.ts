import type { CreatedVaultFile, ObsidianVaultFileAdapter } from "./file-adapter";

import type { FileManager, TFile } from "obsidian";
import { ObsidianVaultPathBoundary } from "./vault-path-boundary";
import type { PathNormalizer } from "./boundary";

export class ObsidianManagedFileAdapter {
  readonly #fileManager: FileManager;
  readonly #paths: ObsidianVaultPathBoundary;

  constructor(
    fileManager: FileManager,
    files: ObsidianVaultFileAdapter,
    normalizePath: PathNormalizer,
  ) {
    this.#fileManager = fileManager;
    this.#paths = new ObsidianVaultPathBoundary(files, normalizePath);
  }

  async rename(filePath: string, newPath: string): Promise<void> {
    const file = this.#paths.resolveFile(filePath);
    const normalizedNewPath = this.#paths.normalize(newPath);
    await this.#fileManager.renameFile(file, normalizedNewPath);
    this.#paths.resolveFile(normalizedNewPath);
  }

  async trash(filePath: string): Promise<void> {
    await this.#trash(this.#paths.resolveFile(filePath));
  }

  async trashCreated(created: CreatedVaultFile): Promise<void> {
    if (!created.isCurrent()) {
      throw new Error("The created file is no longer unchanged.");
    }
    await this.#trash(created.file);
  }

  async #trash(file: TFile): Promise<void> {
    // Older hosts resolve with void on success.
    if (Object.is(await this.#fileManager.trashFile(file), false)) {
      throw new Error("Obsidian could not move the file to trash.");
    }
  }
}

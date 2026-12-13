import type { MetadataGuardedFileRead } from "../../../src/persistence/saving/save-ports";

import { TFile } from "obsidian";
import type { TrackedCreatedVaultFile } from "../../../src/obsidian/vault/file-adapter";

export class TestTFile extends TFile {
  constructor(path: string, size = 0) {
    super();
    this.path = path;
    this.name = path.slice(path.lastIndexOf("/") + 1);
    const extensionStart = this.name.lastIndexOf(".");
    this.basename = extensionStart < 0 ? this.name : this.name.slice(0, extensionStart);
    this.extension = extensionStart < 0 ? "" : this.name.slice(extensionStart + 1);
    this.stat = { ctime: 0, mtime: 0, size };
    this.parent = null;
  }
}

export function ownedFileRead(
  path: string,
  readBack: MetadataGuardedFileRead,
  onCreated: (created: TrackedCreatedVaultFile) => void,
) {
  const created = {
    file: new TestTFile(path, readBack.content.length),
    isCurrent: () => true,
    release: () => undefined,
  };
  onCreated(created);
  return { ...created, readBack };
}

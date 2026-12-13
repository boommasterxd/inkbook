import { TFile, type Vault } from "obsidian";
import { FILE_SCHEMA_LIMITS } from "../../../domain/schema/public";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { hashConfirmedSvgContent } from "../../../persistence/scheduling/trusted-svg-output";
import { scanCanonicalRevisionPrefix } from "../../../persistence/saving/revision-scan";

export interface PersistedIdentity {
  readonly outputHash: string;
  readonly revision: number;
}

export async function readPersistedIdentity(
  documentId: string,
  vault: Pick<Vault, "getFileByPath" | "read">,
  workScheduler: () => WorkScheduler,
): Promise<
  (PersistedIdentity & { readonly content: string; readonly signature: string }) | undefined
> {
  const file = vault.getFileByPath(documentId);
  if (!(file instanceof TFile)) {
    return undefined;
  }
  if (file.stat.size < 0 || file.stat.size > FILE_SCHEMA_LIMITS.totalInputBytes) {
    return undefined;
  }
  const before = fileSignature(file);
  try {
    const content = await vault.read(file);
    if (!sameVaultFile(vault, documentId, file, before)) {
      return undefined;
    }
    const revision = scanCanonicalRevisionPrefix(content);
    if (revision === null) {
      return undefined;
    }
    const outputHash = await hashConfirmedSvgContent(content, {
      workScheduler: workScheduler(),
    });
    return sameVaultFile(vault, documentId, file, before)
      ? { content, outputHash, revision, signature: before }
      : undefined;
  } catch {
    return undefined;
  }
}

function fileSignature(file: TFile): string {
  return `${String(file.stat.ctime)}:${String(file.stat.mtime)}:${String(file.stat.size)}`;
}

function sameVaultFile(
  vault: Pick<Vault, "getFileByPath">,
  documentId: string,
  file: TFile,
  signature: string,
): boolean {
  const current = vault.getFileByPath(documentId);
  return current === file && fileSignature(file) === signature;
}

export function persistedIdentityKey(identity: PersistedIdentity): string {
  return `${String(identity.revision)}-${identity.outputHash}`;
}

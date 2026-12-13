import type { TFile, Vault } from "obsidian";
import type { PreviewContentIdentity } from "./safe-preview-svg";

export function previewSourceIdentity(source: string): PreviewContentIdentity | undefined {
  try {
    const value = new URL(source).searchParams.get("inkbook-revision");
    const match = /^(?<length>\d+)-(?<hash>[a-f0-9]{64})$/u.exec(value ?? "");
    const revision = Number(match?.[1]);
    return match !== null && Number.isSafeInteger(revision)
      ? { revision, outputHash: match[2]! }
      : undefined;
  } catch {
    return undefined;
  }
}

export function matchesPreviewResource(
  vault: Pick<Vault, "getResourcePath">,
  file: TFile,
  source: string,
): boolean {
  try {
    const expected = new URL(vault.getResourcePath(file));
    const actual = new URL(source);
    expected.search = "";
    expected.hash = "";
    actual.search = "";
    actual.hash = "";
    return actual.href === expected.href;
  } catch {
    return false;
  }
}

export function updatePreviewImages(root: HTMLElement, source: string): void {
  const images = root.getElementsByTagName("img");
  for (let index = 0; index < images.length; index += 1) {
    const image = images.item(index);
    if (image !== null) {
      image.src = source;
    }
  }
}

export function withRevision(source: string, revision: string): string {
  try {
    const url = new URL(source);
    url.searchParams.set("inkbook-revision", revision);
    return url.href;
  } catch {
    const separator = source.includes("?") ? "&" : "?";
    return `${source}${separator}inkbook-revision=${encodeURIComponent(revision)}`;
  }
}

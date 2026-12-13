import { FILE_SCHEMA_LIMITS } from "../../../domain/schema/public";
import type { PersistedDocumentIdentity } from "../../../editor/session/session-port";
import type { SafeStaticProof } from "../../../persistence/serialization/input/safe-static-proof";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { inspectTrustedSvgOutput } from "../../../persistence/scheduling/trusted-svg-output";

const MAXIMUM_ROOT_TAG_CHARACTERS = 4096;

function canonicalRootTag(content: string): string | undefined {
  const prefix = content.slice(0, MAXIMUM_ROOT_TAG_CHARACTERS).trimStart();
  if (!prefix.startsWith("<svg")) {
    return undefined;
  }
  const closing = prefix.indexOf(">");
  if (closing < 0) {
    return undefined;
  }
  const tag = prefix.slice(0, closing + 1);
  return /\sdata-inkbook-format=(?:"inkbook"|'inkbook')(?=\s|>)/u.test(tag) ? tag : undefined;
}

export const hasCanonicalInkbookRootMarker = (content: string): boolean =>
  canonicalRootTag(content) !== undefined;

export function recognizeCanonicalInkbookRoot(
  content: string,
): false | { readonly aspectRatio: number } {
  const rootTag = canonicalRootTag(content);
  if (rootTag === undefined) {
    return false;
  }
  const viewBox =
    /\sviewBox=(?:"0 0 2048\.6 (?<doubleHeight>[0-9]+(?:\.[0-9]+)?)"|'0 0 2048\.6 (?<singleHeight>[0-9]+(?:\.[0-9]+)?)')(?=\s|>)/u.exec(
      rootTag,
    );
  const height = Number(viewBox?.[1] ?? viewBox?.[2]);
  if (!Number.isFinite(height) || height <= 0) {
    return false;
  }
  return { aspectRatio: 2048.6 / height };
}

export interface LoadedPreviewSvg {
  readonly aspectRatio: number;
  readonly contentIdentity: PreviewContentIdentity;
  readonly safeSvg: string;
  readonly safeStaticProof?: SafeStaticProof;
}

export type PreviewContentIdentity = PersistedDocumentIdentity;

export interface PreviewInspectionOptions {
  readonly signal?: AbortSignal;
  readonly waitForBackground?: () => Promise<void> | undefined;
  readonly workScheduler: WorkScheduler;
}

export function samePreviewContentIdentity(
  left: PreviewContentIdentity,
  right: PreviewContentIdentity,
): boolean {
  return left.revision === right.revision && left.outputHash === right.outputHash;
}

export async function inspectPreviewSvg(
  source: string | Uint8Array,
  options: PreviewInspectionOptions,
): Promise<LoadedPreviewSvg | null> {
  try {
    const trusted = await inspectTrustedSvgOutput(source, undefined, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      versionPolicy: "editable",
      workScheduler: options.workScheduler,
      ...(options.waitForBackground === undefined
        ? {}
        : { waitForBackground: options.waitForBackground }),
    });
    return {
      aspectRatio: 2_048.6 / trusted.lockedHeight,
      contentIdentity: { outputHash: trusted.outputHash, revision: trusted.revision },
      safeSvg: trusted.content,
      safeStaticProof: trusted.safeStaticProof,
    };
  } catch {
    return null;
  }
}

export async function loadValidatedPreviewSvg(
  source: string,
  owningWindow: Window,
  options: PreviewInspectionOptions,
): Promise<LoadedPreviewSvg> {
  const response = await owningWindow.fetch(
    source,
    options.signal === undefined ? undefined : { signal: options.signal },
  );
  if (!response.ok) {
    throw new Error("The Inkbook preview source could not be loaded.");
  }
  const declaredBytes = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > FILE_SCHEMA_LIMITS.totalInputBytes) {
    throw new Error("The Inkbook preview source exceeds the file limit.");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > FILE_SCHEMA_LIMITS.totalInputBytes) {
    throw new Error("The Inkbook preview source exceeds the file limit.");
  }
  const trusted = await inspectPreviewSvg(bytes, options);
  if (trusted === null) {
    throw new Error("The Inkbook preview source is not safe SVG.");
  }
  return trusted;
}

export function configurePreviewSvg(svg: SVGSVGElement): void {
  svg.classList.add("inkbook-locked-preview-svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("height", "100%");
  svg.setAttribute("preserveAspectRatio", "xMidYMin meet");
  svg.setAttribute("width", "100%");
}

export function immutablePreview(value: LoadedPreviewSvg): LoadedPreviewSvg {
  Object.freeze(value.contentIdentity);
  return Object.freeze(value);
}

export function requirePreviewIdentity(
  value: false | LoadedPreviewSvg,
  identity: PreviewContentIdentity,
): LoadedPreviewSvg {
  if (value === false || !samePreviewContentIdentity(value.contentIdentity, identity)) {
    throw new Error("The Inkbook preview source changed while loading.");
  }
  return value;
}

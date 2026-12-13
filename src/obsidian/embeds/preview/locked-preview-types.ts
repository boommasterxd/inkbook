import type { InkbookColorScheme } from "../../theme/color-scheme";
import type { PreviewContentIdentity } from "./safe-preview-svg";

export interface InkbookLockedPreviewGeometry {
  readonly aspectRatio: number;
  readonly contentIdentity: PreviewContentIdentity;
}

export interface InkbookLockedPreviewDescriptor extends InkbookLockedPreviewGeometry {
  readonly safeSvg?: string;
}

/** Presentation callbacks shared by attached previews and their active scene. */
export interface LockedPreviewPresentation {
  readonly releasePreview?: () => void;
  readonly setPreviewAspectRatio?: (aspectRatio: number) => void;
  readonly refreshPreview?: () => void;
  readonly ensurePreviewReady?: () => Promise<void>;
  readonly setPreviewBackgroundWait?: (wait: (() => Promise<void> | undefined) | undefined) => void;
  readonly setPreviewSource?: (source: string) => Promise<void>;
}

export interface InkbookLockedPreviewSurface {
  readonly releaseHiddenSurface: () => void;
  readonly setLayoutVisible: (visible: boolean) => void;
  readonly element: HTMLButtonElement;
  readonly refresh: () => void;
  readonly getMountedIdentity: () => PreviewContentIdentity | undefined;
  readonly ensureReady: () => Promise<void>;
  readonly setBackgroundWait: (wait: (() => Promise<void> | undefined) | undefined) => void;
  readonly dispose: () => void;
  readonly setDescriptor: (descriptor: InkbookLockedPreviewDescriptor) => void;
  readonly setColorScheme: (scheme: InkbookColorScheme) => void;
  readonly setAspectRatio: (aspectRatio: number) => void;
  readonly setSource: (source: string) => Promise<PreviewContentIdentity | undefined>;
}

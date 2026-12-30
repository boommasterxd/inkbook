import type { AttachmentIdentity } from "../../../editor/session/session-state";
import type { ColorSchemeBroadcaster } from "../../theme/color-scheme";
import type { ExportGeometryCache } from "../export/export-geometry-cache";
import type { HostZoomScroll } from "../live-preview/live-preview-zoom-scroll";
import type { InitialPresentationEntrance } from "./presentation-entrance";
import type { InkbookDocumentRecognitionPort } from "../preview/document-recognition";
import type { Localization } from "../../../domain/localization";
import type { LockedPreviewPresentation } from "../preview/locked-preview";
import type { MarkdownRenderChild } from "obsidian";
import type { MotionPreference } from "../../../rendering/motion/transitions";
import type { NativePdfOptions } from "../export/native-pdf-options";
import type { PresentationLifecycleRegistry } from "./presentation-lifecycle-registry";
import type { PresentationScrollRangeReserve } from "./transition-scroll-stability";
import type { PreviewContentIdentity } from "../preview/safe-preview-svg";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface ResolvedInkbookDocument {
  readonly documentId: string;
  readonly resourceUrl: string;
}

export interface LivePreviewEmbedReference {
  readonly documentId: string;
  readonly from: number;
  readonly kind: "live-preview";
  readonly sourcePath: string;
  readonly to: number;
}

export interface ReadingViewEmbedReference {
  readonly documentId: string;
  readonly kind: "reading-view";
  readonly markdown: string;
  readonly section: {
    readonly lineEnd: number;
    readonly lineStart: number;
    readonly text: string;
  };
  readonly sectionFrom: number;
  readonly sectionTo: number;
  readonly sourcePath: string;
}

export type PresentationEmbedReference = LivePreviewEmbedReference | ReadingViewEmbedReference;

export interface PresentationRemovalSpacing {
  readonly before: number;
  readonly after: number;
}

export interface PresentationRemovalRange {
  readonly from: number;
  readonly to: number;
}

export interface PresentationRemoval {
  begin(range: PresentationRemovalRange): Promise<boolean>;
  reset(): void;
  removeMarkdown?(
    range: PresentationRemovalRange,
    expectedSource: string,
    mutate: () => void,
  ): boolean | undefined;
}

export interface PresentationAttachment extends LockedPreviewPresentation {
  readonly hostZoomScroll?: HostZoomScroll;
  readonly syncReadingScroll?: (owner: Element) => void;
  readonly initialEntrance?: InitialPresentationEntrance;
  readonly removal?: PresentationRemoval;
  readonly attachmentGeneration: number;
  readonly attachmentId: string;
  readonly documentId: string;
  readonly embedReference: PresentationEmbedReference;
  readonly previewContentIdentity?: PreviewContentIdentity;
  readonly root: HTMLElement;
  readonly whenPresented?: Promise<boolean>;
  readonly scrollRangeReserve?: PresentationScrollRangeReserve;
  readonly preview?: HTMLElement;
  readonly scrollOwner: () => HTMLElement | null;
}

export function presentationAttachmentKey(attachment: AttachmentIdentity): string {
  return `${attachment.attachmentId}:${attachment.attachmentGeneration}`;
}

export type PresentationAttachmentInput = Omit<
  PresentationAttachment,
  | "initialEntrance"
  | "removal"
  | "whenPresented"
  | "preview"
  | "previewContentIdentity"
  | "scrollOwner"
  | "scrollRangeReserve"
  | "setPreviewAspectRatio"
  | "refreshPreview"
  | "releasePreview"
  | "ensurePreviewReady"
  | "setPreviewBackgroundWait"
  | "setPreviewSource"
>;

export function presentationPreviewOptions(
  attachment: PresentationAttachment,
): Pick<
  PresentationAttachment,
  | "initialEntrance"
  | "preview"
  | "hostZoomScroll"
  | "syncReadingScroll"
  | "scrollRangeReserve"
  | "setPreviewAspectRatio"
  | "refreshPreview"
  | "releasePreview"
  | "ensurePreviewReady"
  | "setPreviewBackgroundWait"
  | "setPreviewSource"
> {
  return {
    ...(attachment.releasePreview === undefined
      ? {}
      : { releasePreview: attachment.releasePreview }),
    ...(attachment.hostZoomScroll === undefined
      ? {}
      : { hostZoomScroll: attachment.hostZoomScroll }),
    ...(attachment.syncReadingScroll === undefined
      ? {}
      : { syncReadingScroll: attachment.syncReadingScroll }),
    ...(attachment.ensurePreviewReady === undefined
      ? {}
      : { ensurePreviewReady: attachment.ensurePreviewReady }),
    ...(attachment.setPreviewBackgroundWait === undefined
      ? {}
      : { setPreviewBackgroundWait: attachment.setPreviewBackgroundWait }),
    ...(attachment.initialEntrance === undefined
      ? {}
      : { initialEntrance: attachment.initialEntrance }),
    ...(attachment.preview === undefined ? {} : { preview: attachment.preview }),
    ...(attachment.setPreviewAspectRatio === undefined
      ? {}
      : { setPreviewAspectRatio: attachment.setPreviewAspectRatio }),
    ...(attachment.refreshPreview === undefined
      ? {}
      : { refreshPreview: attachment.refreshPreview }),
    ...(attachment.setPreviewSource === undefined
      ? {}
      : { setPreviewSource: attachment.setPreviewSource }),
    ...(attachment.scrollRangeReserve === undefined
      ? {}
      : { scrollRangeReserve: attachment.scrollRangeReserve }),
  };
}

export interface PresentationSessionPort {
  getMotionPreference?(): MotionPreference;
  canPrioritizeReadingPreview?(): boolean;
  mountLockedMenu?(
    attachment: PresentationAttachment,
    activate: () => void,
  ): { close(): void; dispose(): void } | undefined;
  activate(attachment: PresentationAttachment): void;
  detach(attachment: PresentationAttachment): void;
  mount(attachment: PresentationAttachment): void;
}

export interface EmbedIntegrationPorts {
  readonly localization?: Localization | undefined;
  readonly syncReadingScroll?: (owner: Element, sourcePath: string) => void;
  readonly bindNativePdfOptions?: (
    root: HTMLElement,
    sourcePath: string,
  ) => NativePdfOptions | undefined;
  readonly exportGeometryCache?: ExportGeometryCache;
  readonly acquireSchedulingProfile?: (owner: MarkdownRenderChild) => () => void;
  readonly subscribeSchedulingProfile?: (listener: () => void) => () => void;
  readonly renderExportLabel?: (
    label: string,
    target: HTMLElement,
    owner: MarkdownRenderChild,
  ) => Promise<void>;
  readonly readMarkdownSource?: (sourcePath: string) => Promise<string | undefined>;
  readonly prepareStaticExport?: (documentId: string) => Promise<void>;
  readonly workScheduler: (ownerWindow: Window | null) => WorkScheduler;
  readonly documents: InkbookDocumentRecognitionPort;
  readonly lifecycle: PresentationLifecycleRegistry;
  readonly resolveDocument: (
    linkpath: string,
    sourcePath: string,
  ) => ResolvedInkbookDocument | undefined;
  readonly scheme: ColorSchemeBroadcaster;
  readonly sessions: PresentationSessionPort;
}

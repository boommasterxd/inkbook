import { type VisibleOwnerBoundary, resolveVisibleOwnerBoundary } from "./visible-owner-boundary";
import {
  bindFeedbackCanvas,
  clipCanvasFeedbackBoundary,
} from "./presentation-feedback-position-canvas";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";

interface FeedbackRect {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

export interface PresentationFeedbackPosition {
  readonly bottom: number;
  readonly left: number;
  readonly maxInlineSize: number;
  readonly visible: boolean;
}

export interface PresentationFeedbackPositionLifecycle {
  dispose(): void;
  retireSurface?(): void;
}

export type PresentationFeedbackVerticalAnchor = "bottom" | "center";

interface PresentationFeedbackPositionOptions {
  readonly viewportHost?: HTMLElement;
  readonly backdrop?: HTMLElement;
  readonly onVisibilityChanged?: (visible: boolean) => void;
}

export function resolvePresentationFeedbackPosition(
  presentation: FeedbackRect,
  boundary: VisibleOwnerBoundary,
): PresentationFeedbackPosition {
  const left = Math.max(presentation.left, boundary.left);
  const right = Math.min(presentation.right, boundary.right);
  const top = Math.max(presentation.top, boundary.top);
  const bottom = Math.min(presentation.bottom, boundary.bottom);
  const visibleWidth = Math.max(0, right - left);
  const visibleHeight = Math.max(0, bottom - top);
  return {
    bottom: Math.max(0, presentation.bottom - bottom + Math.min(16, visibleHeight / 2)),
    left: left + visibleWidth / 2 - presentation.left,
    maxInlineSize: Math.max(0, visibleWidth - 24),
    visible: visibleWidth > 0 && visibleHeight > 0,
  };
}

export function createPresentationFeedbackPositionLifecycle(
  surface: HTMLElement,
  presentation: HTMLElement,
  verticalAnchor: PresentationFeedbackVerticalAnchor = "bottom",
  workScheduler?: WorkScheduler,
  { viewportHost, backdrop, onVisibilityChanged }: PresentationFeedbackPositionOptions = {},
): PresentationFeedbackPositionLifecycle {
  if (viewportHost !== undefined && verticalAnchor !== "center") {
    throw new Error("Viewport feedback requires a center anchor.");
  }
  const { ownerDocument } = presentation;
  const ownerWindow = ownerDocument.defaultView;
  if (ownerWindow === null) {
    return { dispose: () => undefined };
  }
  if (workScheduler === undefined) {
    throw new Error("Presentation feedback requires a work scheduler.");
  }
  let active = true;
  let measured = false;
  let frame: number | undefined;
  let surfaceActive = true;
  let visible = false;
  let canvas: ReturnType<typeof bindFeedbackCanvas> | undefined;
  const reposition = (): void => {
    if (!active) {
      return;
    }
    if (!measured && verticalAnchor === "center" && !presentation.isConnected) {
      prepareUnmeasuredCenter(surface);
      placeViewportHost(viewportHost, presentation, false);
      return;
    }
    measured = true;
    const frameElement = canvas?.current() ?? presentation;
    if (!surfaceActive) {
      return;
    }
    const presentationBounds = frameElement.getBoundingClientRect();
    const boundary = clipCanvasFeedbackBoundary(
      presentation,
      frameElement,
      resolveVisibleOwnerBoundary(presentation, ownerDocument),
    );
    const position = resolvePresentationFeedbackPosition(presentationBounds, boundary);
    placeViewportHost(viewportHost, presentation, true);
    surface.classList.remove("inkbook-feedback-unmeasured");
    applyPosition(
      surface,
      position,
      presentationBounds,
      boundary,
      verticalAnchor,
      viewportHost !== undefined,
    );
    if (visible !== position.visible) {
      ({ visible } = position);
      onVisibilityChanged?.(visible);
    }
  };
  const schedule = (): void => {
    if (!active || frame !== undefined) {
      return;
    }
    frame = workScheduler.requestFrame(() => {
      frame = undefined;
      reposition();
    }, "input");
  };
  const observer = createResizeObserver(ownerWindow, schedule, surface, presentation);
  if (backdrop !== undefined) {
    canvas = bindFeedbackCanvas(presentation, backdrop, observer, schedule);
  }
  ownerDocument.addEventListener("scroll", schedule, true);
  ownerWindow.addEventListener("resize", schedule, { passive: true });
  reposition();
  if (!presentation.isConnected) {
    schedule();
  }
  return {
    retireSurface: () => {
      surfaceActive = false;
      observer?.unobserve(surface);
    },
    dispose: () => {
      if (!active) {
        return;
      }
      active = false;
      if (frame !== undefined) {
        workScheduler.cancelFrame(frame);
      }
      observer?.disconnect();
      canvas?.dispose();
      ownerDocument.removeEventListener("scroll", schedule, true);
      ownerWindow.removeEventListener("resize", schedule);
    },
  };
}

/** A widget can be created detached and inserted before the next paint. */
function prepareUnmeasuredCenter(surface: HTMLElement): void {
  surface.classList.add("inkbook-feedback-unmeasured");
}

function placeViewportHost(
  host: HTMLElement | undefined,
  presentation: HTMLElement,
  measured: boolean,
): void {
  if (host === undefined) {
    return;
  }
  const space = measured ? "viewport" : "presentation";
  const parent = measured ? presentation.ownerDocument.body : presentation;
  if (host.parentElement !== parent) {
    parent.appendChild(host);
  }
  if (host.dataset.inkbookFeedbackSpace !== space) {
    host.dataset.inkbookFeedbackSpace = space;
  }
}

function applyPosition(
  surface: HTMLElement,
  position: PresentationFeedbackPosition,
  presentation: FeedbackRect,
  boundary: VisibleOwnerBoundary,
  verticalAnchor: PresentationFeedbackVerticalAnchor,
  viewportCoordinates: boolean,
): void {
  if (verticalAnchor === "center") {
    const visibleTop = Math.max(presentation.top, boundary.top);
    const visibleBottom = Math.min(presentation.bottom, boundary.bottom);
    surface.style.removeProperty("inset-block-end");
    surface.style.insetBlockStart = `${String(visibleTop + (visibleBottom - visibleTop) / 2 - (viewportCoordinates ? 0 : presentation.top))}px`;
  } else {
    surface.style.insetBlockEnd = `${String(position.bottom)}px`;
    surface.style.removeProperty("inset-block-start");
  }
  surface.style.insetInlineStart = `${String(position.left + (viewportCoordinates ? presentation.left : 0))}px`;
  surface.style.maxInlineSize = `${String(position.maxInlineSize)}px`;
  surface.style.visibility = position.visible ? "visible" : "hidden";
}

function createResizeObserver(
  ownerWindow: Window,
  schedule: () => void,
  surface: HTMLElement,
  presentation: HTMLElement,
): ResizeObserver | undefined {
  if (!hasResizeObserver(ownerWindow)) {
    return undefined;
  }
  const observer = new ownerWindow.ResizeObserver(schedule);
  observer.observe(surface);
  observer.observe(presentation);
  return observer;
}

function hasResizeObserver(
  ownerWindow: Window,
): ownerWindow is Window & { readonly ResizeObserver: typeof ResizeObserver } {
  return "ResizeObserver" in ownerWindow && typeof ownerWindow.ResizeObserver === "function";
}

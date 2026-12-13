import { type BrowserScrollElement, browserScrollMetrics } from "../../../scrolling/index";
import {
  type ElementBoxMeasurement,
  type ElementContentBox,
  measureElementBox,
} from "../layout/element-content-box";
import { type ScrollBounds, clampScrollTop } from "../../../../editor/zoom/index";
import type { Bounds } from "../../../../domain/geometry/public";
import type { InputPoint } from "../../../../editor/input/index";
import type { ZoomAnchor } from "../../../../editor/zoom/index";
import { readScrollOwnerViewport } from "../../active-scene/active-scene-viewport";

interface ViewportRect {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

export interface NavigationLayoutRead {
  readonly containerBorderBounds?: ElementContentBox;
  readonly containerBorderTop?: number;
  readonly containerBounds: ElementContentBox;
  readonly containerWidth: number;
  readonly embedTopInScrollContent: number;
  readonly ownerViewport: ViewportRect;
  readonly ownerWindow: Window | null;
  readonly scrollOwner: BrowserScrollElement;
  readonly scrollTop: number;
}

export type NavigationCursorLayout = Pick<
  NavigationLayoutRead,
  "containerBounds" | "ownerViewport" | "ownerWindow" | "scrollOwner" | "scrollTop"
>;

/** Project the measured box through our own height/scroll writes without another layout read. */
export function projectNavigationCursorLayout(
  layout: NavigationLayoutRead,
  applied: { readonly blockSize: number; readonly scrollTop: number },
): NavigationCursorLayout {
  const top = layout.containerBounds.top + layout.scrollTop - applied.scrollTop;
  const measured = layout.containerBounds;
  const containerBounds =
    top === measured.top && applied.blockSize === measured.height
      ? measured
      : { ...measured, top, height: applied.blockSize, bottom: top + applied.blockSize };
  return {
    containerBounds,
    ownerViewport: layout.ownerViewport,
    ownerWindow: layout.ownerWindow,
    scrollOwner: layout.scrollOwner,
    scrollTop: applied.scrollTop,
  };
}

export function readNavigationLayout(
  container: HTMLElement,
  scrollOwner: BrowserScrollElement,
  measurement: ElementBoxMeasurement = measureElementBox(container),
): NavigationLayoutRead | undefined {
  const { borderBox, contentBox: containerBounds } = measurement;
  if (!Number.isFinite(containerBounds.width) || containerBounds.width <= 0) {
    return undefined;
  }
  const ownerViewport = readScrollOwnerViewport(scrollOwner);
  const scrollTop = browserScrollMetrics.getScrollTop(scrollOwner);
  return {
    containerBorderBounds: borderBox,
    containerBorderTop: borderBox.top,
    containerBounds,
    containerWidth: containerBounds.width,
    embedTopInScrollContent: scrollTop + containerBounds.top - ownerViewport.top,
    ownerViewport,
    ownerWindow: container.ownerDocument.defaultView,
    scrollOwner,
    scrollTop,
  };
}

export function sameNavigationLayout(
  left: NavigationCursorLayout | undefined,
  right: NavigationCursorLayout,
): boolean {
  return (
    left?.scrollOwner === right.scrollOwner &&
    left.ownerWindow === right.ownerWindow &&
    left.scrollTop === right.scrollTop &&
    sameRect(left.containerBounds, right.containerBounds) &&
    sameRect(left.ownerViewport, right.ownerViewport)
  );
}

function sameRect(left: ViewportRect, right: ViewportRect): boolean {
  return (
    left.left === right.left &&
    left.top === right.top &&
    left.right === right.right &&
    left.bottom === right.bottom
  );
}

export function readOwnerScrollBounds(scrollOwner: BrowserScrollElement): ScrollBounds {
  return {
    min: 0,
    max: Math.max(
      0,
      browserScrollMetrics.getScrollHeight(scrollOwner) -
        browserScrollMetrics.getClientHeight(scrollOwner),
    ),
  };
}

/** Reveal only the caret rectangle in the native owner viewport that remains above an inspector. */
export function planBoundsReveal(
  layout: NavigationLayoutRead,
  bounds: Bounds,
  camera: { readonly x: number; readonly zoom: number },
  viewportBottom?: number,
) {
  const viewport = layout.ownerViewport;
  const box = layout.containerBounds;
  const left = Math.max(box.left, viewport.left) + 16;
  const right = Math.min(box.right, viewport.right) - 16;
  const top = viewport.top + 16;
  const bottom = Math.max(top, Math.min(viewport.bottom, viewportBottom ?? viewport.bottom) - 16);
  const x = box.left + (bounds.minX + camera.x) * camera.zoom;
  const y = box.top + bounds.minY * camera.zoom;
  const width = Math.min((bounds.maxX - bounds.minX) * camera.zoom, Math.max(0, right - left));
  const height = Math.min((bounds.maxY - bounds.minY) * camera.zoom, Math.max(0, bottom - top));
  const rawX = x < left ? left - x : Math.min(0, right - x - width);
  const rawY = y < top ? top - y : Math.min(0, bottom - y - height);
  const panX = Math.abs(rawX) < 0.001 ? 0 : rawX;
  const panY = Math.abs(rawY) < 0.001 ? 0 : rawY;
  const deficit =
    viewportBottom === undefined || panY >= 0
      ? 0
      : Math.max(0, layout.scrollTop - panY - readOwnerScrollBounds(layout.scrollOwner).max);
  return { panX, panY, deficit };
}

export function navigationResizeAnchor(layout: NavigationLayoutRead) {
  return {
    anchorViewportY: (layout.ownerViewport.bottom - layout.ownerViewport.top) / 2,
    embedTopInScrollContent: layout.embedTopInScrollContent,
    oldRenderedContainerHeight: layout.containerBounds.height,
    oldScrollTop: layout.scrollTop,
    scrollBounds: readOwnerScrollBounds(layout.scrollOwner),
    viewportWidth: layout.containerWidth,
  };
}

export function wheelAnchor(
  layout: NavigationLayoutRead,
  event: Pick<WheelEvent, "clientX" | "clientY">,
): ZoomAnchor {
  return {
    anchorX: event.clientX - layout.containerBounds.left,
    anchorViewportY: event.clientY - layout.ownerViewport.top,
  };
}

export function localScreenPointAnchor(
  layout: NavigationLayoutRead,
  point: InputPoint,
): ZoomAnchor {
  return {
    anchorX: point.x,
    anchorViewportY: layout.containerBounds.top + point.y - layout.ownerViewport.top,
  };
}

export function pagePointAnchor(
  layout: NavigationLayoutRead,
  point: InputPoint,
  cameraX: number,
  zoom: number,
): ZoomAnchor {
  return {
    anchorX: (point.x + cameraX) * zoom,
    anchorViewportY: layout.containerBounds.top + point.y * zoom - layout.ownerViewport.top,
  };
}

export function visibleCenterPoint(
  layout: NavigationLayoutRead,
  cameraX: number,
  zoom: number,
): InputPoint {
  const centerX = intersectionCenter(
    layout.containerBounds.left,
    layout.containerBounds.right,
    layout.ownerViewport.left,
    layout.ownerViewport.right,
  );
  const centerY = intersectionCenter(
    layout.containerBounds.top,
    layout.containerBounds.bottom,
    layout.ownerViewport.top,
    layout.ownerViewport.bottom,
  );
  return {
    x: (centerX - layout.containerBounds.left) / zoom - cameraX,
    y: (centerY - layout.containerBounds.top) / zoom,
  };
}

export function applyNativePan(
  scrollTop: number,
  screenDeltaY: number,
  bounds: ScrollBounds,
): number {
  return clampScrollTop(scrollTop - screenDeltaY, bounds);
}

function intersectionCenter(
  start: number,
  end: number,
  clipStart: number,
  clipEnd: number,
): number {
  const visibleStart = Math.max(start, clipStart);
  const visibleEnd = Math.min(end, clipEnd);
  if (visibleStart <= visibleEnd) {
    return (visibleStart + visibleEnd) / 2;
  }
  return start < clipStart ? clipStart : clipEnd;
}

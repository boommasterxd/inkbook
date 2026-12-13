import type { ActivePageLayout, PageHeightUpdate } from "./page-layout";
import type { ActiveEditorLayoutOptions } from "./layout-contracts";
import type { ActiveHeightTransition } from "./height-transition";
import type { PageV1 } from "../../../../domain/schema/public";
import { alignPageHeightToWritingLine } from "../../../../domain/geometry/public";

export interface HeightFrameRead {
  readonly renderedHeight: number;
}

interface PageHeightOptions {
  readonly container: HTMLElement;
  readonly renderer: ActiveEditorLayoutOptions["renderer"];
  readonly transition: ActiveHeightTransition;
  readonly pageLayout: ActivePageLayout;
  readonly insets: () => number;
  readonly page: () => PageV1;
  readonly contentHeight: (page: PageV1) => number;
  readonly committedHeight: () => number;
  readonly onComplete: () => void;
}

/** Applies page height updates while keeping the scene surface and outer container in sync. */
export class ActiveEditorPageHeight {
  public constructor(private readonly options: PageHeightOptions) {}

  public apply(
    update: PageHeightUpdate,
    page: PageV1,
    frameRead: HeightFrameRead | undefined,
    zoom: number | undefined,
    reducedMotion: boolean,
  ): void {
    const { renderer, transition, pageLayout } = this.options;
    const minimumHeight = this.options.contentHeight(page);
    pageLayout.retainMinimumHeight(minimumHeight);
    const targetHeight = Math.max(update.height, minimumHeight);
    if (zoom === undefined) {
      renderer.setPage(page, targetHeight);
      return;
    }
    if (!update.animate) {
      transition.cancel();
      renderer.setPage(page, targetHeight);
      this.writeFrame(targetHeight, zoom);
      this.options.onComplete();
      return;
    }
    const insets = this.options.insets();
    const targetRenderedHeight = targetHeight * zoom + insets;
    const currentRenderedHeight =
      frameRead?.renderedHeight ?? this.readFrame()?.renderedHeight ?? targetRenderedHeight;
    const currentPageHeight = (currentRenderedHeight - insets) / zoom;
    renderer.setPage(
      page,
      alignPageHeightToWritingLine(page, Math.max(targetHeight, currentPageHeight)),
    );
    transition.begin({
      applyFrame: (renderedHeight) =>
        this.writeFrame((renderedHeight - this.options.insets()) / zoom, zoom),
      applySurfaceTarget: () => {
        const renderedPage = this.options.page();
        renderer.setPage(
          renderedPage,
          Math.max(targetHeight, this.options.contentHeight(renderedPage)),
        );
      },
      currentRenderedHeight,
      onComplete: this.options.onComplete,
      sceneCommitPending: () => renderer.hasPendingSceneCommit,
      stabilizeScroll: !pageLayout.selectionMoveActive,
      targetRenderedHeight,
    });
    if (reducedMotion) {
      transition.finishImmediately();
    }
  }

  public cancelAtBoundary(applyFrame: boolean, zoom: number | undefined): number | undefined {
    const { transition, pageLayout, renderer } = this.options;
    const cancelled = transition.cancelAtCurrent();
    if (cancelled === undefined || zoom === undefined || zoom <= 0) {
      return undefined;
    }
    const currentPageHeight = (cancelled.renderedHeight - this.options.insets()) / zoom;
    const completed = cancelled.settleToTarget ? pageLayout.completeTransitions() : undefined;
    const retainedHeight = completed?.height ?? currentPageHeight;
    const safeHeight = Math.max(
      retainedHeight,
      pageLayout.height ?? 0,
      this.options.committedHeight(),
    );
    if (completed === undefined) {
      pageLayout.cancelTransitions(retainedHeight);
    }
    renderer.setPage(this.options.page(), safeHeight);
    if (applyFrame && completed !== undefined) {
      this.writeFrame(safeHeight, zoom);
    }
    return safeHeight;
  }

  public readFrame(measuredHeight?: number): HeightFrameRead | undefined {
    const renderedHeight = Math.max(
      0,
      measuredHeight ?? this.options.container.getBoundingClientRect().height,
    );
    return Number.isFinite(renderedHeight) ? { renderedHeight } : undefined;
  }

  public writeFrame(pageHeight: number, zoom: number): void {
    const renderedHeight = pageHeight * zoom + this.options.insets();
    this.options.container.style.blockSize = `${String(renderedHeight)}px`;
    this.options.renderer.invalidateLayout();
  }
}

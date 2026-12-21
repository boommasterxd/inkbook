import type { ActiveEditorCameraUpdate, ActiveEditorNavigationOptions } from "./navigation-types";
import { type NavigationCursorLayout, sameNavigationLayout } from "./navigation-layout";
import { reduceInput } from "../../../../editor/input/index";

type FeedbackOptions = Pick<ActiveEditorNavigationOptions, "getInput" | "setInput"> & {
  readonly applyCamera: NonNullable<ActiveEditorNavigationOptions["applyCamera"]>;
};

/** Retains only feedback actually applied, never an unmeasured camera assumption. */
export class NavigationFeedback {
  #camera: ActiveEditorCameraUpdate | undefined;
  #layout: NavigationCursorLayout | undefined;
  #anchorTop: number | undefined;
  readonly #options: FeedbackOptions;

  public constructor(options: FeedbackOptions) {
    this.#options = options;
  }

  public reset(): void {
    this.#camera = undefined;
    this.#layout = undefined;
    this.#anchorTop = undefined;
  }

  /** Reuse only the fraction lost to native scroll rounding on the same geometry. */
  public anchorScrollTop(layout: NavigationCursorLayout): number {
    const previous = this.#layout;
    return this.#anchorTop !== undefined &&
      previous?.scrollOwner === layout.scrollOwner &&
      previous.scrollTop === layout.scrollTop &&
      previous.containerBounds.top === layout.containerBounds.top &&
      previous.containerBounds.width === layout.containerBounds.width &&
      previous.ownerViewport.top === layout.ownerViewport.top
      ? this.#anchorTop
      : layout.scrollTop;
  }

  public apply(
    camera: ActiveEditorCameraUpdate,
    layout: NavigationCursorLayout,
    fitZoom: number,
    anchorTop?: number,
  ): void {
    // The host can report whole CSS pixels even on high-density displays.
    const ratio = layout.ownerWindow?.devicePixelRatio ?? 1;
    const rounding = ratio > 0 && ratio < 1 ? 0.5 / ratio : 0.5;
    this.#anchorTop =
      anchorTop !== undefined && Math.abs(anchorTop - layout.scrollTop) <= rounding
        ? anchorTop
        : undefined;
    const input = this.#options.getInput();
    const inputChanged = input.zoom !== camera.zoom || input.fitZoom !== fitZoom;
    if (inputChanged) {
      this.#options.setInput(
        reduceInput(input, { type: "configure", fitZoom, zoom: camera.zoom }).state,
      );
    }
    if (
      !inputChanged &&
      this.#camera?.x === camera.x &&
      this.#camera.zoom === camera.zoom &&
      sameNavigationLayout(this.#layout, layout)
    ) {
      return;
    }
    this.#options.applyCamera(camera, layout);
    this.#camera = camera;
    this.#layout = layout;
  }
}

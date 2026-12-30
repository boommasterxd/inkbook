import { PAGE_WIDTH, derivePageExtent } from "../../../domain/geometry/public";
import {
  type ScrollBounds,
  applyAnchoredZoom,
  calculateZoomLimits,
} from "../../../editor/zoom/index";
import { cubicBezier, keyframes, mix } from "motion";
import type { ActiveEditorViewState } from "../active-editor/navigation/navigation";
import type { PageV1 } from "../../../domain/schema/public";
import { TRANSITION_DURATIONS } from "../../../rendering/motion/transitions";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { measureElementBox } from "../active-editor/layout/element-content-box";

const LOCK_LAYOUT_DURATION_MS = 240;
const lockLayoutEase = cubicBezier(1 / 3, 0, 2 / 3, 1);
const LOCK_PRESENTATION_DURATION_MS = Math.max(
  LOCK_LAYOUT_DURATION_MS,
  TRANSITION_DURATIONS.toolbarEnterExit,
);
const activeTransitions = new WeakMap<HTMLElement, LockedFitTransition>();

interface LockedFitLayoutOptions {
  readonly workScheduler: WorkScheduler;
  readonly anchor: SceneLayoutAnchor | undefined;
  readonly applyResize: (update: SceneLayoutUpdate) => boolean;
  readonly beginScrollStability?: (minimumRangeReserve: number) => () => void;
  readonly container: HTMLElement;
  readonly maximumBottom: number | undefined;
  readonly oldViewState: ActiveEditorViewState;
  readonly page: PageV1;
  readonly reducedMotion: boolean;
  readonly restoreViewState: (state: ActiveEditorViewState) => boolean;
}

export interface LockedFitTransition {
  /** Give the first visible camera change a paint before admitting the preview. */
  afterFirstPaint(): Promise<void>;
  /** Applies the exact final camera and height once, synchronously. */
  finish(): void;
  /** Stops pending animation work without applying the locked target. */
  cancel(): void;
  /** Releases viewport stabilization after the editor-to-preview handoff. */
  releaseViewportStability(): void;
}

export function applyLockedFitLayout(options: LockedFitLayoutOptions): LockedFitTransition {
  const previous = activeTransitions.get(options.container);
  previous?.cancel();
  previous?.releaseViewportStability();
  const measurement = measureElementBox(options.container);
  const width = Math.max(1, measurement.contentBox.width);
  const fitZoom = width / PAGE_WIDTH;
  const { lockedHeight } = derivePageExtent(options.page, options.maximumBottom ?? null);
  const transition = new LockLayoutTransition(options, {
    fitZoom,
    lockedHeight,
    oldBlockSize: Math.max(0, measurement.borderBox.height),
    verticalInsets: Math.max(0, measurement.borderBox.height - measurement.contentBox.height),
    width,
  });
  activeTransitions.set(options.container, transition);
  transition.start();
  transition.retainViewportStability(
    options.beginScrollStability?.(minimumLockRangeReserve(options.anchor, transition.target)),
  );
  return transition;
}

interface SceneLayoutAnchor {
  readonly anchorViewportY: number;
  readonly embedTopInScrollContent: number;
  readonly oldScrollTop: number;
  readonly scrollBounds: ScrollBounds;
  readonly viewportWidth: number;
}

export interface SceneLayoutUpdate {
  readonly cameraX: number;
  readonly fitZoom: number;
  readonly scrollTop?: number;
  readonly zoom: number;
}

interface ActiveLayoutOptions {
  readonly anchor: SceneLayoutAnchor | undefined;
  readonly applyResize: (update: SceneLayoutUpdate) => boolean;
  readonly container: HTMLElement;
  readonly currentViewState: ActiveEditorViewState;
  readonly restoreViewState: (state: ActiveEditorViewState) => boolean;
  readonly targetBlockSize: string;
  readonly targetViewState: ActiveEditorViewState;
}

export function restoreActiveLayout(options: ActiveLayoutOptions): void {
  activeTransitions.get(options.container)?.cancel();
  const targetBlockSize = Number.parseFloat(options.targetBlockSize);
  const pageHeight = targetBlockSize / options.targetViewState.zoom;
  const measurement = measureElementBox(options.container);
  const anchored =
    Number.isFinite(pageHeight) && pageHeight >= 0
      ? resolveAnchoredLayout(
          { ...options, oldViewState: options.currentViewState },
          options.targetViewState,
          pageHeight,
          targetBlockSize,
          measurement.contentBox.width,
          measurement.borderBox.height,
        )
      : undefined;
  options.container.style.blockSize = options.targetBlockSize;
  if (Number.isFinite(pageHeight) && pageHeight >= 0) {
    applyResolvedLayout(options, options.targetViewState, anchored);
  } else {
    options.restoreViewState(options.targetViewState);
  }
}

interface LockTarget {
  readonly fitZoom: number;
  readonly lockedHeight: number;
  readonly oldBlockSize: number;
  readonly verticalInsets: number;
  readonly width: number;
}

class LockLayoutTransition implements LockedFitTransition {
  readonly #options: LockedFitLayoutOptions;
  readonly #workScheduler: WorkScheduler;
  readonly #startTime: number;
  readonly #target: LockTarget;
  #frame: number | undefined;
  #releaseViewportStability: (() => void) | undefined;
  #settled = false;
  #onFirstChange: (() => void) | undefined;
  readonly #firstChange = new Promise<void>((resolve) => {
    this.#onFirstChange = resolve;
  });
  readonly #progressFrames = keyframes({
    duration: LOCK_LAYOUT_DURATION_MS,
    keyframes: [0, 1],
    ease: lockLayoutEase,
  });

  public constructor(options: LockedFitLayoutOptions, target: LockTarget) {
    const ownerWindow = options.container.ownerDocument.defaultView;
    if (ownerWindow === null) {
      throw new Error("The lock transition requires an owning window.");
    }
    this.#options = options;
    this.#workScheduler = options.workScheduler;
    this.#startTime = options.workScheduler.now();
    this.#target = target;
    options.container.style.blockSize = `${String(target.oldBlockSize)}px`;
    options.container.classList.add("inkbook-lock-layout");
  }

  public get target(): LockTarget {
    return this.#target;
  }

  public start(): void {
    if (!this.#options.reducedMotion) {
      this.#scheduleFrame();
    }
  }

  public async afterFirstPaint(): Promise<void> {
    if (this.#settled || this.#options.reducedMotion) {
      return;
    }
    await this.#firstChange;
    if (!this.#settled) {
      await this.#workScheduler.nextFrame();
    }
  }

  public finish(): void {
    if (this.#settled) {
      return;
    }
    this.#cancelFrame();
    this.#apply(1);
    this.#settle();
  }

  public cancel(): void {
    if (this.#settled) {
      return;
    }
    this.#cancelFrame();
    this.#settle();
  }

  public releaseViewportStability(): void {
    const release = this.#releaseViewportStability;
    this.#releaseViewportStability = undefined;
    release?.();
  }

  public retainViewportStability(release: (() => void) | undefined): void {
    this.#releaseViewportStability = release;
  }

  readonly #tick = (time: number): void => {
    this.#frame = undefined;
    if (!this.#options.container.isConnected) {
      this.cancel();
      return;
    }
    const frame = this.#progressFrames.next(Math.max(0, time - this.#startTime));
    this.#apply(frame.value);
    if (frame.value > 0 && this.#onFirstChange) {
      this.#markFirstChange();
    }
    if (!frame.done) {
      this.#scheduleFrame();
    } else {
      this.#settle();
    }
  };

  #apply(progress: number): void {
    const targetView = {
      cameraX: mix(this.#options.oldViewState.cameraX, 0, progress),
      zoom: mix(this.#options.oldViewState.zoom, this.#target.fitZoom, progress),
    };
    const blockSize = mix(
      this.#target.oldBlockSize,
      this.#target.lockedHeight * this.#target.fitZoom + this.#target.verticalInsets,
      progress,
    );
    const anchored = resolveAnchoredLayout(
      this.#options,
      targetView,
      this.#target.lockedHeight,
      blockSize,
      this.#target.width,
      this.#target.oldBlockSize,
    );
    this.#options.container.style.blockSize = `${String(blockSize)}px`;
    applyResolvedLayout(this.#options, targetView, anchored);
  }

  #scheduleFrame(): void {
    // Let the browser paint the camera before the hidden preview consumes the remaining budget.
    this.#frame = this.#workScheduler.requestFrame(this.#tick, "input", "before-background");
  }

  #cancelFrame(): void {
    if (this.#frame !== undefined) {
      this.#workScheduler.cancelFrame(this.#frame);
    }
    this.#frame = undefined;
  }

  #markFirstChange(): void {
    this.#onFirstChange?.();
    this.#onFirstChange = undefined;
  }

  #settle(): void {
    this.#settled = true;
    this.#markFirstChange();
    if (activeTransitions.get(this.#options.container) === this) {
      this.#options.container.classList.remove("inkbook-lock-layout");
      activeTransitions.delete(this.#options.container);
    }
  }
}

function minimumLockRangeReserve(
  anchor: SceneLayoutAnchor | undefined,
  target: LockTarget,
): number {
  if (anchor === undefined || Math.abs(anchor.oldScrollTop - anchor.scrollBounds.max) > 0.5) {
    return 0;
  }
  const targetBlockSize = target.lockedHeight * target.fitZoom + target.verticalInsets;
  return Math.max(0, target.oldBlockSize - targetBlockSize);
}

function resolveAnchoredLayout(
  options: Pick<LockedFitLayoutOptions, "anchor" | "oldViewState">,
  target: ActiveEditorViewState,
  pageHeight: number,
  targetBlockSize: number,
  contentWidth: number,
  oldBlockSize: number,
): SceneLayoutUpdate | undefined {
  const { anchor } = options;
  if (anchor === undefined) {
    return undefined;
  }
  const width = Math.max(1, contentWidth);
  const fitZoom = width / PAGE_WIDTH;
  const anchored = applyAnchoredZoom({
    anchor: { anchorViewportY: anchor.anchorViewportY, anchorX: anchor.viewportWidth / 2 },
    containerWidth: width,
    derivedPageHeight: pageHeight,
    embedTopInScrollContent: anchor.embedTopInScrollContent,
    oldCameraX: options.oldViewState.cameraX,
    oldScrollTop: anchor.oldScrollTop,
    oldZoom: options.oldViewState.zoom,
    requestedZoom: target.zoom,
    scrollBounds: {
      min: anchor.scrollBounds.min,
      max: Math.max(
        anchor.scrollBounds.min,
        anchor.scrollBounds.max + targetBlockSize - oldBlockSize,
      ),
    },
    zoomLimits: calculateZoomLimits(fitZoom),
  });
  return {
    cameraX: anchored.camera.x,
    fitZoom,
    zoom: anchored.camera.zoom,
  };
}

function applyResolvedLayout(
  options: Pick<LockedFitLayoutOptions, "applyResize" | "restoreViewState">,
  target: ActiveEditorViewState,
  update: SceneLayoutUpdate | undefined,
): void {
  if (update === undefined || !options.applyResize(update)) {
    options.restoreViewState(target);
  }
}

export { LOCK_PRESENTATION_DURATION_MS };

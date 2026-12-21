import type { InputPoint, InputState } from "../../../../editor/input/index";
import {
  type NavigationLayoutRead,
  localScreenPointAnchor,
  wheelAnchor,
} from "./navigation-layout";
import {
  type ZoomFrameState,
  accumulateWheelSteps,
  accumulateZoomInput,
  calculateZoomLimits,
  consumeWheelFrame,
  consumeZoomFrame,
  continuousWheelZoomFactor,
  createWheelZoomState,
  createZoomFrameState,
  zoomFactorForSteps,
  zoomFrameHasPending,
} from "../../../../editor/zoom/index";
import { isContinuousZoomWheel, wheelZoomNormalization } from "./navigation-helpers";
import type { ActiveEditorWheelInput } from "./navigation-types";
import { NavigationPinch } from "./navigation-pinch";

const ZOOM_OUT_STEP = zoomFactorForSteps(-1);

/** Owns the bounded input pending between centrally admitted navigation frames. */
export class NavigationPendingInput {
  public frame = createZoomFrameState();
  #continuous = createZoomFrameState();
  #wheel = createWheelZoomState();
  public readonly pinch = new NavigationPinch();
  #point: InputPoint | Pick<ActiveEditorWheelInput, "clientX" | "clientY"> | undefined;

  /** Queue the scene alongside input when a single frame could expose a full zoom step. */
  public expandsViewport(zoom: number): boolean {
    return (
      this.#continuous.factor <= ZOOM_OUT_STEP ||
      this.#wheel.pendingSteps <= -1 ||
      this.frame.factor <= ZOOM_OUT_STEP ||
      (this.pinch.pendingZoom ?? zoom) <= zoom * ZOOM_OUT_STEP
    );
  }

  public get pending(): boolean {
    return (
      this.pinch.pending ||
      zoomFrameHasPending(this.#continuous) ||
      Math.abs(this.#wheel.pendingSteps) >= 1 ||
      zoomFrameHasPending(this.frame)
    );
  }

  public queueKeyboardStep(step: -1 | 1, point: InputPoint | null): void {
    this.#point =
      point !== null && Number.isFinite(point.x) && Number.isFinite(point.y)
        ? { x: point.x, y: point.y }
        : undefined;
    this.frame = accumulateZoomInput(this.frame, { factor: zoomFactorForSteps(step) });
  }

  public queueWheelZoom(
    event: ActiveEditorWheelInput,
    physicallyHeldModifier: boolean,
    input: Pick<InputState, "fitZoom" | "zoom">,
  ): void {
    this.#point = { clientX: event.clientX, clientY: event.clientY };
    if (!isContinuousZoomWheel(event)) {
      this.#wheel = accumulateWheelSteps(this.#wheel, -Math.sign(event.deltaY));
      return;
    }
    this.#continuous = accumulateZoomInput(this.#continuous, {
      factor: continuousWheelZoomFactor(
        event.deltaY,
        wheelZoomNormalization(physicallyHeldModifier),
      ),
    });
    if (physicallyHeldModifier) {
      return;
    }
    // A trackpad pinch takes over from discrete zoom without losing direct pan.
    if (this.#wheel.pendingSteps !== 0) {
      this.#wheel = createWheelZoomState();
    }
    if (this.frame.factor !== 1) {
      this.frame = { ...this.frame, factor: 1 };
    }
    // Discard overshoot at each sample so a reversal in the same frame moves immediately.
    const { minZoom, maxZoom } = calculateZoomLimits(input.fitZoom);
    const factor = Math.max(
      minZoom / input.zoom,
      Math.min(maxZoom / input.zoom, this.#continuous.factor),
    );
    if (factor !== this.#continuous.factor) {
      this.#continuous = { ...this.#continuous, factor };
    }
  }

  public consumeFrame() {
    if (this.#wheel.pendingSteps !== 0) {
      const wheel = consumeWheelFrame(this.#wheel);
      this.#wheel = wheel.state;
      if (wheel.frame.factor !== 1) {
        this.frame = accumulateZoomInput(this.frame, { factor: wheel.frame.factor });
      }
    }
    let { frame } = this;
    if (frame.factor === 1) {
      this.frame = createZoomFrameState();
    } else {
      const reduction = consumeZoomFrame(frame);
      this.frame = reduction.state;
      ({ frame } = reduction);
    }
    if (this.#continuous.factor === 1) {
      return frame;
    }
    frame = accumulateZoomInput(frame, this.#continuous);
    this.#continuous = createZoomFrameState();
    return frame;
  }

  public withAnchor(frame: ZoomFrameState, layout: NavigationLayoutRead): ZoomFrameState {
    const point = this.#point;
    if (point === undefined || frame.factor === 1) {
      return frame;
    }
    const anchor =
      "clientX" in point ? wheelAnchor(layout, point) : localScreenPointAnchor(layout, point);
    return { ...frame, anchor };
  }

  public clearAnchor(): void {
    this.#point = undefined;
  }

  public clear(): void {
    this.pinch.reset();
    this.#continuous = createZoomFrameState();
    this.#wheel = createWheelZoomState();
    this.frame = createZoomFrameState();
    this.clearAnchor();
  }
}

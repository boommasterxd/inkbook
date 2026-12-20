import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { playMenuMotionGroup } from "../feedback/menu-motion";

const DIRECTION_THRESHOLD_PX = 6;
const DISMISS_DISTANCE_RATIO = 0.5;
const DISMISS_VELOCITY_PX_PER_MS = 0.45;

interface PhoneSheetSwipeOptions {
  readonly workScheduler: WorkScheduler;
  readonly backdrop: HTMLElement;
  readonly close: () => void;
  readonly onDragStart?: () => void;
  readonly onSettled?: () => void;
  readonly durationMs: number | (() => number);
  readonly ownerWindow: Window;
  readonly scroll: HTMLElement;
  readonly surface: HTMLElement;
}

interface SwipeGesture {
  dragging: boolean;
  height: number;
  offset: number;
  readonly pointerId: number;
  readonly startTime: number;
  readonly startX: number;
  readonly startY: number;
  readonly target: Element;
}

export class PhoneSheetSwipeController {
  #capturedPointerId: number | undefined;
  #clickTimer: number | undefined;
  #clickTarget: Element | undefined;
  #dragFrame: number | undefined;
  #gesture: SwipeGesture | undefined;
  #pendingDragDistance: number | undefined;
  #pendingDragHeight: number | undefined;
  readonly #options: PhoneSheetSwipeOptions;
  #resetStop: (() => void) | undefined;
  #suppressClick = false;

  public constructor(options: PhoneSheetSwipeOptions) {
    this.#options = options;
    this.syncScrollPosition();
  }

  public dispose(): void {
    this.prepareClose();
    this.#clearClickSuppression();
    this.#resetPresentation();
    delete this.#options.surface.dataset.scrollPosition;
  }

  public finishMotion(): void {
    if (this.#options.surface.dataset.swipeState === "settling") {
      this.#finishSettle();
    }
  }

  public handleClick = (event: Event): void => {
    if (!this.#suppressClick) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.#clearClickSuppression();
  };

  public handleLostPointerCapture = (event: PointerEvent): void => {
    const { surface } = this.#options;
    if (event.target !== surface || surface.hasPointerCapture?.(event.pointerId)) {
      return;
    }
    if (this.#capturedPointerId === event.pointerId) {
      this.#capturedPointerId = undefined;
    }
    this.#interruptGesture(event);
  };

  public handlePointerCancel = (event: PointerEvent): void => {
    this.#interruptGesture(event);
  };

  #interruptGesture(event: PointerEvent): void {
    const gesture = this.#gesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    this.#gesture = undefined;
    this.#releasePointer();
    if (gesture.dragging) {
      this.#settle();
    }
  }

  public handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" || this.#gesture !== undefined) {
      return;
    }
    const { target } = event;
    if (!isElement(target)) {
      return;
    }
    const fromHandle = target.closest(".inkbook-adaptive-panel-drag-region") !== null;
    if (!fromHandle && this.#options.scroll.scrollTop > 0) {
      return;
    }
    this.#gesture = {
      dragging: false,
      height: 0,
      offset: 0,
      pointerId: event.pointerId,
      startTime: event.timeStamp,
      startX: event.clientX,
      startY: event.clientY,
      target,
    };
    if (fromHandle) {
      this.#beginDrag(event);
    }
  };

  public handlePointerMove = (event: PointerEvent): void => {
    const gesture = this.#gesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    const deltaX = event.clientX - gesture.startX;
    const deltaY = event.clientY - gesture.startY;
    if (!gesture.dragging && !this.#claimDownwardGesture(event, deltaX, deltaY)) {
      return;
    }
    event.preventDefault();
    const distance = Math.max(0, gesture.offset + deltaY);
    this.#renderDrag(distance, gesture.height);
  };

  public handlePointerUp = (event: PointerEvent): void => {
    const gesture = this.#gesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    this.#gesture = undefined;
    this.#releasePointer();
    if (!gesture.dragging) {
      return;
    }
    event.preventDefault();
    this.#suppressFollowingClick(gesture.target);
    const distance = Math.max(0, gesture.offset + event.clientY - gesture.startY);
    this.#renderDrag(distance, gesture.height);
    this.#flushPendingDrag();
    const elapsed = Math.max(1, event.timeStamp - gesture.startTime);
    const { height } = gesture;
    const threshold = height > 0 ? height * DISMISS_DISTANCE_RATIO : Infinity;
    if (
      distance >= threshold ||
      Math.max(0, distance - gesture.offset) / elapsed >= DISMISS_VELOCITY_PX_PER_MS
    ) {
      this.#options.close();
      return;
    }
    this.#settle();
  };

  public prepareClose(): void {
    this.#gesture = undefined;
    this.#releasePointer();
    this.#flushPendingDrag();
    this.#captureExitPosition();
    this.#cancelResetWork();
    delete this.#options.surface.dataset.swipeState;
    delete this.#options.backdrop.dataset.swipeState;
  }

  public syncScrollPosition = (): void => {
    const position = this.#options.scroll.scrollTop > 0 ? "away" : "top";
    if (this.#options.surface.dataset.scrollPosition !== position) {
      this.#options.surface.dataset.scrollPosition = position;
    }
  };

  #beginDrag(event: PointerEvent): void {
    const gesture = this.#gesture;
    if (gesture === undefined || gesture.dragging) {
      return;
    }
    gesture.dragging = true;
    gesture.height = this.#options.surface.getBoundingClientRect().height;
    const { surface } = this.#options;
    const interrupted =
      surface.dataset.swipeState === "settling" || surface.dataset.presence === "entering";
    if (interrupted) {
      gesture.offset = this.#visibleDistance(gesture.height);
    }
    this.#options.onDragStart?.();
    this.#cancelResetWork();
    this.#cancelDragFrame();
    this.#options.surface.dataset.swipeState = "dragging";
    this.#options.backdrop.dataset.swipeState = "dragging";
    delete surface.dataset.presence;
    this.#clearExitPosition();
    if (interrupted) {
      this.#applyDrag(gesture.offset, gesture.height);
    }
    if (event.pointerType === "touch") {
      // An inertial scroll behind a dismissed sheet consumes the next tap in Chromium.
      surface.addEventListener("touchmove", preventSheetFling, { once: true, passive: false });
    }
    this.#capturePointer(gesture.pointerId);
    event.preventDefault();
  }

  #capturePointer(pointerId: number): void {
    const { surface } = this.#options;
    if (typeof surface.setPointerCapture !== "function") {
      return;
    }
    try {
      surface.setPointerCapture(pointerId);
      this.#capturedPointerId = pointerId;
    } catch {
      // Synthetic or already-ended pointers cannot acquire native capture.
    }
  }

  #releasePointer(): void {
    const pointerId = this.#capturedPointerId;
    this.#capturedPointerId = undefined;
    const { surface } = this.#options;
    surface.removeEventListener("touchmove", preventSheetFling);
    if (pointerId !== undefined && surface.hasPointerCapture?.(pointerId)) {
      surface.releasePointerCapture(pointerId);
    }
  }

  #visibleDistance(height: number): number {
    const { translate } = this.#options.ownerWindow.getComputedStyle(this.#options.surface);
    const vertical = translate.trim().split(/\s+/)[1] ?? "0";
    const value = Number.parseFloat(vertical);
    return Number.isFinite(value)
      ? Math.max(0, vertical.endsWith("%") ? (height * value) / 100 : value)
      : 0;
  }

  #claimDownwardGesture(event: PointerEvent, deltaX: number, deltaY: number): boolean {
    if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < DIRECTION_THRESHOLD_PX) {
      return false;
    }
    if (deltaY <= 0 || Math.abs(deltaY) <= Math.abs(deltaX)) {
      this.#gesture = undefined;
      return false;
    }
    this.#beginDrag(event);
    return true;
  }

  #clearClickSuppression(): void {
    this.#suppressClick = false;
    this.#clickTarget?.removeEventListener("click", this.handleClick, true);
    this.#clickTarget = undefined;
    if (this.#clickTimer === undefined) {
      return;
    }
    this.#options.ownerWindow.clearTimeout(this.#clickTimer);
    this.#clickTimer = undefined;
  }

  #renderDrag(distance: number, height: number): void {
    this.#pendingDragDistance = distance;
    this.#pendingDragHeight = height;
    if (this.#dragFrame !== undefined) {
      return;
    }
    this.#dragFrame = this.#options.workScheduler.requestFrame(() => {
      this.#dragFrame = undefined;
      const pendingDistance = this.#pendingDragDistance;
      const pendingHeight = this.#pendingDragHeight;
      this.#pendingDragDistance = undefined;
      this.#pendingDragHeight = undefined;
      if (pendingDistance === undefined || pendingHeight === undefined) {
        return;
      }
      this.#applyDrag(pendingDistance, pendingHeight);
    }, "input");
  }

  #applyDrag(distance: number, height: number): void {
    this.#options.surface.style.setProperty("translate", `0 ${String(distance)}px`);
    const effectiveHeight = Math.max(1, height);
    this.#options.backdrop.style.setProperty(
      "opacity",
      String(1 - Math.min(1, distance / effectiveHeight)),
    );
  }

  #settle(): void {
    const durationMs =
      typeof this.#options.durationMs === "number"
        ? this.#options.durationMs
        : this.#options.durationMs();
    if (durationMs === 0) {
      this.#finishSettle();
      return;
    }
    this.#flushPendingDrag();
    this.#options.surface.dataset.swipeState = "settling";
    this.#options.backdrop.dataset.swipeState = "settling";
    const surfacePosition = this.#options.surface.style.translate || "0 0";
    const backdropOpacity = this.#options.backdrop.style.opacity || "1";
    this.#resetStop = playMenuMotionGroup(
      [
        { element: this.#options.surface, keyframes: { translate: [surfacePosition, "0 0"] } },
        { element: this.#options.backdrop, keyframes: { opacity: [backdropOpacity, "1"] } },
      ],
      durationMs,
      () => this.#finishSettle(),
    );
  }

  #finishSettle(): void {
    this.#resetPresentation();
    this.#options.onSettled?.();
  }

  #suppressFollowingClick(target: Element): void {
    this.#clearClickSuppression();
    this.#suppressClick = true;
    this.#clickTarget = target;
    target.addEventListener("click", this.handleClick, true);
    this.#clickTimer = this.#options.ownerWindow.setTimeout(() => {
      this.#clickTimer = undefined;
      this.#clearClickSuppression();
    }, 0);
  }

  #cancelResetWork(): void {
    this.#resetStop?.();
    this.#resetStop = undefined;
  }

  #cancelDragFrame(): void {
    if (this.#dragFrame !== undefined) {
      this.#options.workScheduler.cancelFrame(this.#dragFrame);
      this.#dragFrame = undefined;
    }
    this.#pendingDragDistance = undefined;
    this.#pendingDragHeight = undefined;
  }

  #flushPendingDrag(): void {
    if (this.#dragFrame !== undefined) {
      this.#options.workScheduler.cancelFrame(this.#dragFrame);
      this.#dragFrame = undefined;
    }
    const distance = this.#pendingDragDistance;
    const height = this.#pendingDragHeight;
    this.#pendingDragDistance = undefined;
    this.#pendingDragHeight = undefined;
    if (distance !== undefined && height !== undefined) {
      this.#applyDrag(distance, height);
    }
  }

  #resetPresentation(): void {
    this.#cancelResetWork();
    this.#cancelDragFrame();
    delete this.#options.surface.dataset.swipeState;
    delete this.#options.backdrop.dataset.swipeState;
    this.#options.surface.style.removeProperty("translate");
    this.#options.backdrop.style.removeProperty("opacity");
    this.#clearExitPosition();
  }

  #captureExitPosition(): void {
    const { surface, backdrop, ownerWindow } = this.#options;
    const moving =
      surface.dataset.swipeState === "settling" || surface.dataset.presence === "entering";
    const translate = moving
      ? ownerWindow.getComputedStyle(surface).translate
      : surface.style.translate;
    const opacity = moving
      ? ownerWindow.getComputedStyle(backdrop).opacity
      : backdrop.style.opacity;
    if (translate) {
      surface.style.setProperty(
        "--inkbook-adaptive-panel-drag",
        translate.trim().split(/\s+/)[1] ?? "0px",
      );
    }
    if (opacity) {
      backdrop.style.setProperty("--inkbook-adaptive-panel-backdrop-opacity", opacity);
    }
    surface.style.removeProperty("translate");
    backdrop.style.removeProperty("opacity");
  }

  #clearExitPosition(): void {
    this.#options.surface.style.removeProperty("--inkbook-adaptive-panel-drag");
    this.#options.backdrop.style.removeProperty("--inkbook-adaptive-panel-backdrop-opacity");
  }
}

function preventSheetFling(event: TouchEvent): void {
  if (event.cancelable && event.touches.length === 1) {
    event.preventDefault();
  }
}

function isElement(target: EventTarget | null): target is Element {
  return target !== null && "closest" in target;
}

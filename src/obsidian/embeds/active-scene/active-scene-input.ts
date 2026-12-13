import type { SceneInputHandlers, SvgSceneRenderer } from "../../../rendering/scene/index";

import type { ActiveEditorController } from "../active-editor/controller";
import { CanvasTouchBoundary } from "./canvas-touch-boundary";
import { containsEventTarget } from "../embed-dom";

export function createSceneInputHandlers(
  controller: () => ActiveEditorController | undefined,
): SceneInputHandlers {
  return {
    contextmenu: (event) => controller()?.handleContextMenu(event),
    keydown: (event) => controller()?.handleKeyDown(event),
    pointercancel: (event) => controller()?.handlePointerCancel(event),
    pointerdown: (event) => controller()?.handlePointerDown(event),
    pointermove: (event) => controller()?.handlePointerMove(event),
    pointerup: (event) => controller()?.handlePointerUp(event),
    wheel: (event) => controller()?.handleWheel(event),
  };
}

export function attachActiveSceneInputListeners(
  renderer: SvgSceneRenderer,
  controller: ActiveEditorController,
  pointerBoundary: HTMLElement = renderer.inputSurface,
): () => void {
  const touchBoundary = new CanvasTouchBoundary(renderer.inputSurface, {
    onPenPointerCancel: (event) => controller.handlePointerCancel(event),
    onPenPointerMove: (event) => controller.handlePointerMove(event),
    onPenPointerStart: (event) => controller.handlePointerDown(event),
    onPenPointerUp: (event) => controller.handlePointerUp(event),
    onPrimaryTouchStart: () => controller.preparePrimaryTouchStart(),
    onTouchInterrupted: () => controller.recoverInterruptedTouch(),
    onTouchPointerMove: (event) => controller.handlePointerMove(event),
    onTouchPointerStart: (event) => controller.handlePointerDown(event),
    onTouchTerminal: (pointerId) => controller.recoverTouchTerminal(pointerId),
    shouldBlockTouchEvent: () => controller.blocksNativeTouchScrolling(),
  });
  const lostCapture = (event: PointerEvent): void => controller.handleLostPointerCapture(event);
  const paste = (event: ClipboardEvent): void => {
    if (controller.handlePaste(event.clipboardData, true)) {
      event.preventDefault();
    }
  };
  const pointerEnter = (): void => controller.handlePointerBoundary(true);
  const pointerLeave = (): void => controller.handlePointerBoundary(false);
  const { ownerDocument } = renderer.inputSurface;
  const documentKeyDown = (event: KeyboardEvent): void => {
    if (
      !isWithinSurface(renderer.inputSurface, event.target) &&
      controller.handleDocumentKeyDown(event)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const documentPaste = (event: ClipboardEvent): void => {
    if (
      !isWithinSurface(renderer.inputSurface, event.target) &&
      controller.handlePaste(event.clipboardData)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  renderer.inputSurface.addEventListener("lostpointercapture", lostCapture);
  renderer.inputSurface.addEventListener("paste", paste);
  pointerBoundary.addEventListener("pointerenter", pointerEnter);
  pointerBoundary.addEventListener("pointerleave", pointerLeave);
  ownerDocument.addEventListener("keydown", documentKeyDown, true);
  ownerDocument.addEventListener("paste", documentPaste, true);
  return () => {
    touchBoundary.dispose();
    renderer.inputSurface.removeEventListener("lostpointercapture", lostCapture);
    renderer.inputSurface.removeEventListener("paste", paste);
    pointerBoundary.removeEventListener("pointerenter", pointerEnter);
    pointerBoundary.removeEventListener("pointerleave", pointerLeave);
    ownerDocument.removeEventListener("keydown", documentKeyDown, true);
    ownerDocument.removeEventListener("paste", documentPaste, true);
  };
}

function isWithinSurface(surface: HTMLElement, target: EventTarget | null): boolean {
  return containsEventTarget(surface, target);
}

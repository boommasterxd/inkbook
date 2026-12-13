import type { GestureController, GestureControllerPorts } from "../../../../editor/gestures/public";
import type { InputAction, PointerSample } from "../../../../editor/input/index";
import { type SelectionFrameSession, selectElement } from "../../../../editor/selection/public";
import type { ActiveEditorActions } from "../controller-actions";
import type { ActiveEditorAvailability } from "../controller-availability";
import type { ActiveEditorChromeState } from "../controller-chrome-state";
import type { ActiveEditorControllerOptions } from "../controller-types";
import type { ActiveEditorHandleInteraction } from "../previews/handle-interaction";
import type { ActiveEditorHistory } from "../history";

import type { ActiveEditorKeyboardController } from "./controller-keyboard";
import type { ActiveEditorLongPressScheduler } from "./long-press";
import type { ActiveEditorMenuController } from "../controller-menu";
import type { ActiveEditorNavigation } from "../navigation/navigation";
import type { ActivePointerCaptureOwner } from "./pointer-capture";
import { CanvasKeyboardSelection } from "./canvas-keyboard-selection";
import type { EditableDocumentModel } from "../../document-session/vault-document-session";
import { KeyboardHandleInteraction } from "../previews/keyboard-handle-interaction";
import type { LongPressAction } from "../../../../editor/input/input-types";
import type { PreparedElementHistory } from "../prepared-element-history";
import { RENDER_BANDS } from "../../../../domain/commands/render-bands";
import { createActiveEditorGestureController } from "./controller-gesture-factory";

interface ActiveEditorInputFactoryOptions {
  readonly controller: ActiveEditorControllerOptions;
  readonly geometry: readonly [
    ActiveEditorHandleInteraction,
    SelectionFrameSession,
    PreparedElementHistory,
  ];
  readonly actions: ActiveEditorActions;
  readonly activateElement?: GestureControllerPorts["activateElement"];
  readonly availability: Pick<ActiveEditorAvailability, "setPending" | "acceptsInput">;
  readonly beginPreview: GestureControllerPorts["beginPreview"];
  readonly cancelActiveGesture: () => boolean;
  readonly capturePointer: (pointerId: number) => void;
  readonly captures: Pick<ActivePointerCaptureOwner, "release">;
  readonly chromeState: Pick<ActiveEditorChromeState, "closeFlyout">;
  readonly dispatch: (action: InputAction) => void;
  readonly hasStableGeometryGesture: () => boolean;
  readonly history: ActiveEditorHistory;
  readonly lastScreenPointer: () => PointerSample | null;
  readonly longPress: ActiveEditorLongPressScheduler;
  readonly longPressTarget: (pointerId: number) => LongPressAction["target"];
  readonly menus: ActiveEditorMenuController;
  readonly model: EditableDocumentModel;
  readonly navigation: ActiveEditorNavigation;
  readonly onStateChanged: () => void;
  readonly selection: () => ReadonlySet<string>;
  readonly setSelection: (selection: ReadonlySet<string>) => void;
}

export function createActiveEditorInputControllers(
  options: ActiveEditorInputFactoryOptions,
): readonly [ActiveEditorKeyboardController, GestureController] {
  const clearSelection = () => options.setSelection(new Set());
  const closeFlyout = () => {
    const closed = options.chromeState.closeFlyout();
    if (closed) {
      options.menus.closeToolbar();
    }
    return closed;
  };
  const selectAll = () =>
    options.setSelection(
      new Set(RENDER_BANDS.flatMap((band) => options.model.store.materializeBandOrder(band))),
    );
  const { ownerDocument } = options.controller.renderer.inputSurface;
  const canvasSelection = createCanvasSelection(options);
  const keyboard = createActiveEditorKeyboardController(
    [
      options.actions,
      options.history,
      options.navigation,
      ownerDocument,
      options.controller.onFeedback,
      (pending) => options.availability.setPending(pending),
    ],
    [options.lastScreenPointer, () => !options.hasStableGeometryGesture()],
    [clearSelection, selectAll, () => options.selection().size],
    [
      () => ownerDocument.activeElement,
      options.cancelActiveGesture,
      closeFlyout,
      (position) => options.dispatch({ type: "context-menu", source: "keyboard", ...position }),
    ],
    options.controller.deviceSettings.keyboardShortcuts,
    canvasSelection,
  );
  const openContextMenu: GestureControllerPorts["openContextMenu"] = (source, position) =>
    options.menus.openFromSource(
      source,
      source === "keyboard" ? position : options.navigation.pagePointFromScreen(position),
    );
  const selectOne: GestureControllerPorts["selectElement"] = (elementId, mode) =>
    options.setSelection(selectElement(options.selection(), elementId, mode));
  const gestures = createActiveEditorGestureController(
    [openContextMenu, options.beginPreview],
    [
      (anchor) => options.navigation.beginPinchScreen(anchor),
      () => options.navigation.finish(),
      (deltaX, deltaY) => {
        if (deltaX !== 0) {
          options.navigation.pan(deltaX);
        }
        if (deltaY !== undefined && deltaY !== 0) {
          options.navigation.scroll(deltaY);
        }
      },
      (kind) => (kind === "page-pan" ? options.navigation.revert() : options.navigation.finish()),
      () => options.navigation.revert(),
      (anchor, factor) => options.navigation.updatePinchScreen(anchor, factor),
    ],
    [
      (pointerId) => options.longPress.cancel(pointerId),
      options.capturePointer,
      (pointerId) => options.captures.release(pointerId),
      (pointerId, delayMs) =>
        options.longPress.schedule(pointerId, delayMs, () => {
          const target = options.longPressTarget(pointerId);
          options.dispatch({
            type: "long-press",
            pointerId,
            ...(target === undefined ? {} : { target }),
          });
        }),
    ],
    [clearSelection, selectOne, options.activateElement],
    [options.onStateChanged, options.onStateChanged],
  );
  return [keyboard, gestures];
}

function createCanvasSelection(options: ActiveEditorInputFactoryOptions): CanvasKeyboardSelection {
  const [handles, frames, preparedHistory] = options.geometry;
  const geometryOptions = {
    controller: options.controller,
    handles,
    frames,
    preparedHistory,
    navigation: options.navigation,
    selection: options.selection,
    setSelection: options.setSelection,
    enabled: () => options.availability.acceptsInput && !options.hasStableGeometryGesture(),
    zoom: () => options.navigation.zoom,
  };
  const geometry = new KeyboardHandleInteraction({
    ...geometryOptions,
    settled: () => undefined,
  });
  return new CanvasKeyboardSelection({
    ...geometryOptions,
    geometryInteraction: geometry,
  });
}
import { createActiveEditorKeyboardController } from "./controller-keyboard-factory";

import * as Scrolling from "../../scrolling/index";
import {
  ActiveEditorNavigation,
  type ActiveEditorNavigationOptions,
} from "./navigation/navigation";
import { ActiveEditorStyleSession, type ActiveEditorStyleSessionOptions } from "./style-session";
import { type InputState, createInputState } from "../../../editor/input/index";
import { ActiveEditorActions } from "./controller-actions";
import { ActiveEditorBackgroundSession } from "./background-session";

import type { ActiveEditorChromeState } from "./controller-chrome-state";
import type { ActiveEditorControllerOptions } from "./controller-types";
import { ActiveEditorHandleInteraction } from "./previews/handle-interaction";
import type { ActiveEditorHistory } from "./history";
import { ActiveEditorHistoryTraversal } from "./history-traversal";
import { ActiveEditorMenuController } from "./controller-menu";
import type { ActivePointerCaptureOwner } from "./input/pointer-capture";
import { CoalescedPointerInput } from "./input/coalesced-input";
import type { GestureController } from "../../../editor/gestures/public";
import type { NavigationCursorLayout } from "./navigation/navigation-layout";
import type { PointerSample } from "../../../editor/input/index";
import { PreparedElementHistory } from "./prepared-element-history";
import type { SelectionFrameSession } from "../../../editor/selection/public";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { activeSceneViewportFromBounds } from "../active-scene/active-scene-viewport";
import { createCanvasImageCropOpening } from "./controller-image-crop";
import { derivePageExtent } from "../../../domain/geometry/public";
import { visibleSelectionCenter } from "./controller-elements";

export interface ActiveEditorInteractionsOptions {
  readonly finishText?: () => Promise<boolean>;
  readonly onHandleSettled?: () => void;
  readonly registerApplied?: import("./prepared-element-history").PreparedElementHistoryOptions["registerApplied"];
  readonly reflowText?: import("./previews/handle-interaction-contracts").ActiveEditorHandleInteractionOptions["reflowText"];
  readonly onPasteText?: import("./controller-clipboard").ActiveEditorClipboardOptions["onPasteText"];
  readonly controller: ActiveEditorControllerOptions;
  readonly dispatchMove: (pointer: PointerSample) => void;
  readonly history: ActiveEditorHistory;
  readonly isAttached: () => boolean;
  readonly isEnabled: () => boolean;
  readonly navigation: ActiveEditorNavigation;
  readonly lastSessionPointer: () => PointerSample | null;
  readonly onPasteCommitted: () => void;
  readonly ownerWindow: Window;
  readonly onPendingChanged: (pending: boolean) => void;
  readonly scrollOwner: () => Scrolling.BrowserScrollElement;
  readonly selection: () => ReadonlySet<string>;
  readonly selectionFrames: SelectionFrameSession;
  readonly setSelection: (selection: ReadonlySet<string>) => void;
  readonly snapping: () => ActiveEditorControllerOptions["snapping"];
}

export function createControllerStyleSession(
  controller: ActiveEditorControllerOptions,
  options: Pick<
    ActiveEditorStyleSessionOptions,
    | "onSelectionGeometryChanged"
    | "onStateChanged"
    | "selection"
    | "selectionFrames"
    | "preparedHistory"
    | "isEnabled"
    | "controlsOverride"
    | "iconOverride"
    | "applyOverride"
    | "fontOptions"
    | "preview"
  >,
): ActiveEditorStyleSession {
  return new ActiveEditorStyleSession({
    localization: controller.localization,
    ...options,
    defaults: controller.defaults,
    history: controller.history,
    sceneStore: controller.sceneStore,
    selectionIdentity: options.selection,
    store: controller.model.store,
  });
}

export function createControllerHistorySessions(options: {
  readonly controller: ActiveEditorControllerOptions;
  readonly history: ActiveEditorHistory;
  readonly onPendingChanged: (pending: boolean) => void;
}): readonly [ActiveEditorBackgroundSession, ActiveEditorHistoryTraversal] {
  const { controller } = options;
  return [
    new ActiveEditorBackgroundSession({
      backgroundSpacing: controller.backgroundSpacing,
      history: options.history,
      model: controller.model,
      onPageChanged: controller.onPageChanged,
      onPagePreviewFinish: controller.onPagePreviewFinish,
      onPagePreview: controller.onPagePreview,
      onStateChanged: controller.onStateChanged,
    }),
    new ActiveEditorHistoryTraversal({
      history: options.history,
      onPendingChanged: options.onPendingChanged,
      onStateChanged: controller.onStateChanged,
    }),
  ];
}

export function createActiveEditorInteractions(options: ActiveEditorInteractionsOptions) {
  const { controller } = options;
  const preparedHistory = new PreparedElementHistory({
    history: options.history,
    isAttached: options.isAttached,
    model: controller.model,
    motion: controller.renderer,
    onPendingChanged: options.onPendingChanged,
    workScheduler: controller.workScheduler,
    ...(options.reflowText === undefined ? {} : { reflowText: options.reflowText }),
    ...(options.registerApplied === undefined ? {} : { registerApplied: options.registerApplied }),
  });
  const actions = new ActiveEditorActions({
    onImportImages: controller.onImportImages,
    onCropImage:
      controller.onCropImage ??
      createCanvasImageCropOpening(controller, options.onPendingChanged, options.scrollOwner),
    ...(options.finishText === undefined ? {} : { finishText: options.finishText }),
    copyTextFieldsAsText: controller.copyTextFieldsAsText ?? false,
    confirmEraseAll: controller.confirmEraseAll,
    currentSelection: options.selection,
    history: options.history,
    isAttached: options.isAttached,
    isEnabled: options.isEnabled,
    model: controller.model,
    onCopyEmbed: controller.onCopyEmbed,
    onDeleteEmbed: controller.onDeleteEmbed,
    onFeedback: controller.onFeedback,
    onPasteCommitted: options.onPasteCommitted,
    onPendingChanged: options.onPendingChanged,
    onStateChanged: controller.onStateChanged,
    ownerWindow: options.ownerWindow,
    workScheduler: controller.workScheduler,
    renderer: controller.renderer,
    sceneStore: controller.sceneStore,
    setSelection: options.setSelection,
    lastSessionPointer: options.lastSessionPointer,
    visibleCenter: () => options.navigation.visibleCenter(),
    ...(options.onPasteText === undefined ? {} : { onPasteText: options.onPasteText }),
  });
  return {
    actions,
    coalesced: new CoalescedPointerInput({
      dispatchMove: options.dispatchMove,
      frameScheduler: controller.workScheduler,
      now: () => controller.workScheduler.now(),
      project: (event) => options.navigation.screenPointer(event),
    }),
    handles: new ActiveEditorHandleInteraction({
      ...(options.onHandleSettled === undefined
        ? {}
        : { onGestureSettled: options.onHandleSettled }),
      ...(options.reflowText === undefined ? {} : { reflowText: options.reflowText }),
      frameScheduler: controller.workScheduler,
      workScheduler: controller.workScheduler,
      history: options.history,
      layout: controller.selectionMoveLayout,
      model: controller.model,
      pageToScreen: (point) => options.navigation.localPointFromPage(point),
      preparedHistory,
      renderer: controller.renderer,
      sceneStore: controller.sceneStore,
      selectionFrames: options.selectionFrames,
      selection: options.selection,
      snapping: options.snapping,
      zoom: () => options.navigation.zoom,
    }),
    menus: new ActiveEditorMenuController({
      onOpenFonts: controller.onOpenFonts,
      ...(controller.textFonts === undefined ? {} : { library: controller.textFonts }),
      resources: () => controller.model.fontResources ?? [],
      localization: controller.localization,
      workScheduler: controller.workScheduler,
      actions,
      factory: controller.menuFactory,
      inputSurface: controller.renderer.inputSurface,
      ...(controller.keymap === undefined ? {} : { keymap: controller.keymap }),
      ...(controller.createPhoneSheetHost === undefined
        ? {}
        : { createPhoneSheetHost: controller.createPhoneSheetHost }),
      ownerDocument: controller.container.ownerDocument,
      selectionSize: () => options.selection().size,
      storeSize: () => controller.model.store.size,
      toScreenPoint: (point) => options.navigation.screenPoint(point),
      visibleSelectionCenter: () =>
        visibleSelectionCenter(controller.sceneStore, options.selection()),
    }),
    preparedHistory,
  };
}

export function createControllerNavigation(options: {
  readonly controller: ActiveEditorControllerOptions;
  readonly getInput: ActiveEditorNavigationOptions["getInput"];
  readonly onCancelPinch: () => void;
  readonly isSelectionMoveActive: () => boolean;
  readonly renderSelection: () => void;
  readonly adoptCursorLayout?: (layout: NavigationCursorLayout) => void;
  readonly scrollOwner: ActiveEditorNavigationOptions["scrollOwner"];
  readonly setInput: ActiveEditorNavigationOptions["setInput"];
}): ActiveEditorNavigation {
  const { controller } = options;
  let appliedZoom = options.getInput().zoom;
  return new ActiveEditorNavigation({
    workScheduler: controller.workScheduler,
    onCancelPinch: options.onCancelPinch,
    onNavigationActive: (active) => controller.model.setNavigationActive?.(active),
    activePageHeight: () =>
      controller.selectionMoveLayout.currentHeight?.() ??
      derivePageExtent(controller.model.page, controller.model.store.getMaximumBottom() ?? null)
        .activeHeight,
    applyCamera: (camera, layout) => {
      if (layout === undefined) {
        controller.renderer.setCamera(camera);
      } else {
        options.adoptCursorLayout?.(layout);
        controller.renderer.setCamera(
          camera,
          activeSceneViewportFromBounds(layout.containerBounds, layout.ownerViewport),
        );
        controller.onNavigationLayout?.(layout);
      }
      if (camera.zoom !== appliedZoom || !options.isSelectionMoveActive()) {
        options.renderSelection();
      }
      appliedZoom = camera.zoom;
      controller.renderer.flushPointerFeedbackFrame(undefined, true);
    },
    applyZoomLayout: controller.applyZoomLayout,
    container: controller.container,
    getInput: options.getInput,
    renderer: controller.renderer,
    scrollOwner: options.scrollOwner,
    setInput: options.setInput,
  });
}

export function resetActiveEditorForDisable(
  [chrome, menus, handles, captures, gestures]: readonly [
    ActiveEditorChromeState,
    ActiveEditorMenuController,
    ActiveEditorHandleInteraction,
    ActivePointerCaptureOwner,
    GestureController,
  ],
  [model, navigation, penGuard]: readonly [
    { setGestureActive(active: boolean): void },
    ActiveEditorNavigation,
    { stop(): void },
  ],
  [dispatchReset, releasePointer]: readonly [() => void, (pointerId: number) => void],
): void {
  if (chrome.closeFlyout()) {
    menus.closeToolbar();
  }
  dispatchReset();
  const handlePointerId = handles.activePointerId;
  if (handlePointerId !== undefined && handles.cancel(handlePointerId)) {
    releasePointer(handlePointerId);
    navigation.finish();
  }
  captures.releaseAll();
  gestures.cancelActivePreview();
  model.setGestureActive(false);
  penGuard.stop();
}

export function createControllerInputState(options: ActiveEditorControllerOptions) {
  return createInputState({
    activeTool: options.startupTool,
    deviceFingerDrawingEnabled: options.deviceSettings.fingerDrawingEnabled,
  });
}

export function createControllerPenGuard(workScheduler: WorkScheduler) {
  return new Scrolling.PenScrollGuard({
    listeners: Scrolling.browserScrollListeners,
    metrics: Scrolling.browserScrollMetrics,
    scheduler: Scrolling.createAnimationFrameScheduler(workScheduler),
  });
}

export function hasStableGeometryGesture(
  input: InputState,
  handles: ActiveEditorHandleInteraction,
): boolean {
  return (
    handles.activePointerId !== undefined ||
    input.interaction?.phase === "select-pending" ||
    input.interaction?.phase === "lasso" ||
    input.interaction?.phase === "eraser-gesture"
  );
}

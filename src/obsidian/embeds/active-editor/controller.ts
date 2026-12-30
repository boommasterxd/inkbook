import * as Chrome from "./controller-chrome";
import * as EditorInput from "../../../editor/input/index";
import * as Helpers from "./controller-helpers";
import * as InputConnections from "./controller-input-connections";
import * as Interactions from "./controller-interactions";
import * as Scrolling from "../../scrolling/index";
import * as ToolCursor from "./input/tool-cursor-controller";
import { ActiveEditorNavigation, type ActiveEditorViewState } from "./navigation/navigation";
import { ActiveEditorTouchMode, createActiveEditorTouchMode } from "./input/controller-touch-mode";
import type { GestureController, GesturePreviewStart } from "../../../editor/gestures/public";
import type { ToolbarAction, ToolbarLayoutStage, ToolbarState } from "../../../rendering/ui/index";
import { applyInputAction, cancelHandle, configureInputTool } from "./input/controller-dispatch";
import { ActiveEditorAvailability } from "./controller-availability";
import type { ActiveEditorBackgroundSession } from "./background-session";
import { ActiveEditorChromeState } from "./controller-chrome-state";
import type { ActiveEditorControllerOptions } from "./controller-types";
import type { ActiveEditorHistoryTraversal } from "./history-traversal";
import type { ActiveEditorKeyboardController } from "./input/controller-keyboard";
import { ActiveEditorLongPressScheduler } from "./input/long-press";
import { ActiveEditorPointerController } from "./input/controller-pointer";
import type { ActiveEditorResizeUpdate } from "./layout/layout";
import { ActivePointerCaptureOwner } from "./input/pointer-capture";
import type { SynchronousClipboardData as ClipboardData } from "./clipboard-reader";
import type { ContextMenuAction } from "../../menus/index";
import type { NavigationCursorLayout as CursorLayout } from "./navigation/navigation-layout";
import { PendingSelection } from "./previews/pending-selection";
import { SelectionFrameSession } from "../../../editor/selection/public";
import { createActiveEditorPreview } from "./previews/controller-previews";
import { createActiveEditorSelectionEdgeDrag } from "./previews/controller-selection-edge";
import { createControllerTextBindings } from "./controller-text-bindings";
import { resolveSnappingPointerOverride } from "./previews/snapping-settings";
import { textPastePoint } from "./controller-text";
export class ActiveEditorController {
  readonly #interactions: ReturnType<typeof Interactions.createActiveEditorInteractions>;
  readonly #textBindings: ReturnType<typeof createControllerTextBindings>;
  readonly #onboarding: ReturnType<typeof Chrome.createActiveEditorChrome>;
  readonly #pendingSelection = new PendingSelection();
  readonly #cursor: ToolCursor.ActiveToolCursorController;
  readonly #availability: ActiveEditorAvailability;
  readonly #background: ActiveEditorBackgroundSession;
  readonly #captures: ActivePointerCaptureOwner;
  readonly #chromeState: ActiveEditorChromeState;
  readonly #gestures: GestureController;
  readonly #historyTraversal: ActiveEditorHistoryTraversal;
  readonly #keyboard: ActiveEditorKeyboardController;
  readonly #pointer: ActiveEditorPointerController;
  readonly #routing: ReturnType<typeof InputConnections.createControllerInputRouter>;
  #input: EditorInput.InputState;
  readonly #longPress: ActiveEditorLongPressScheduler;
  readonly #onStateChanged: () => void;
  readonly #ownerWindow: Window;
  readonly #penGuard: Scrolling.PenScrollGuard<Scrolling.BrowserScrollElement>;
  #snapping: ActiveEditorControllerOptions["snapping"];
  #holdToShape: ActiveEditorControllerOptions["holdToShape"];
  #snappingInversion: { readonly inverted: boolean; readonly pointerId: number } | undefined;
  #scrollOwner: Scrolling.BrowserScrollElement;
  readonly #toolbarAction = this.handleToolbarAction.bind(this);
  readonly #selectionEdgeDrag: ReturnType<typeof createActiveEditorSelectionEdgeDrag>;
  readonly #selectionFrames = new SelectionFrameSession(() =>
    this.#interactions.handles.renderSelection(),
  );
  readonly #navigation: ActiveEditorNavigation;
  #selection: ReadonlySet<string> = new Set();
  readonly #touchMode: ActiveEditorTouchMode;
  #leftHanded: boolean;
  readonly #resetForDisable = (): void => {
    this.#keyboard?.cancelSelection();
    this.#interactions?.preparedHistory.cancel();
    this.#cursor?.clear();
    this.#snappingInversion = undefined;
    Interactions.resetActiveEditorForDisable(
      [
        this.#chromeState,
        this.#interactions.menus,
        this.#interactions.handles,
        this.#captures,
        this.#gestures,
      ],
      [this.options.model, this.#navigation, this.#penGuard],
      [() => this.#dispatch({ type: "reset" }), (pointerId) => this.#captures.release(pointerId)],
    );
  };
  public constructor(private readonly options: ActiveEditorControllerOptions) {
    this.#onStateChanged = () =>
      Chrome.refreshActiveEditorChrome(
        [this.#cursor, this.#interactions?.menus],
        options.onStateChanged,
      );
    this.#chromeState = new ActiveEditorChromeState(this.#onStateChanged);
    this.#ownerWindow = Helpers.activeEditorWindow(options.container);
    this.#longPress = new ActiveEditorLongPressScheduler(this.#ownerWindow);
    this.#captures = new ActivePointerCaptureOwner(options.renderer.inputSurface);
    [this.#scrollOwner, this.#snapping] = [options.scrollOwner, structuredClone(options.snapping)];
    this.#holdToShape = structuredClone(options.holdToShape);
    this.#availability = new ActiveEditorAvailability({
      inputSurface: this.options.renderer.inputSurface,
      onDisabled: this.#resetForDisable,
      onStateChanged: this.#onStateChanged,
    });
    [this.#background, this.#historyTraversal] = Interactions.createControllerHistorySessions({
      controller: options,
      history: this.options.history,
      onPendingChanged: (pending) => this.#availability.setPending(pending),
    });
    this.#touchMode = createActiveEditorTouchMode(options);
    this.#leftHanded = options.deviceSettings.leftHandedToolbar;
    this.#input = Interactions.createControllerInputState(options);
    if (Helpers.isShapeTool(options.startupTool)) {
      this.#chromeState.selectShape(options.startupTool);
    }
    this.#penGuard = Interactions.createControllerPenGuard(this.options.workScheduler);
    this.#navigation = Interactions.createControllerNavigation({
      controller: options,
      getInput: () => this.#input,
      onCancelPinch: () => this.#cancelActiveGesture(),
      isSelectionMoveActive: () => this.#input.interaction?.phase === "element-move",
      renderSelection: () => this.#interactions.handles.renderCameraSelection(),
      adoptCursorLayout: (layout) => this.#cursor?.adoptNavigationLayout(layout),
      scrollOwner: this.#scrollOwner,
      setInput: (input) => (this.#input = input),
    });
    this.#selectionEdgeDrag = createActiveEditorSelectionEdgeDrag({
      layout: options.selectionMoveLayout,
      navigation: this.#navigation,
      ownerWindow: this.#ownerWindow,
      workScheduler: this.options.workScheduler,
      scrollOwner: () => this.#scrollOwner,
    });
    this.#interactions = this.#createInteractions(options);
    this.#textBindings = createControllerTextBindings(options, {
      handles: this.#interactions.handles,
      captures: this.#captures,
      pointer: () => this.#pointer,
      menus: this.#interactions.menus,
      navigation: this.#navigation,
      selection: () => this.#selection,
      setSelection: (selection) => this.#setSelection(selection),
      selectionFrames: this.#selectionFrames,
      preparedHistory: this.#interactions.preparedHistory,
      isEnabled: () => this.#availability.acceptsInput,
      onStateChanged: this.#onStateChanged,
      onSelectionGeometryChanged: () => this.#interactions.handles.renderSelection(),
      onFinished: () => this.#configureTool("select"),
    });
    const inputBindings = this.#inputBindings(options);
    [this.#keyboard, this.#gestures] = InputConnections.createControllerInputControllers(
      options,
      inputBindings,
    );
    this.#cursor = ToolCursor.createActiveToolCursorController(
      [options.container, this.options.renderer],
      [() => this.#input, () => this.#textBindings.styles.defaults],
      [this.#availability, this.#interactions.menus, this.#interactions.handles, this.#navigation],
      () => this.#scrollOwner.getBoundingClientRect(),
    );
    this.#pointer = InputConnections.createControllerPointerController(inputBindings);
    this.#routing = InputConnections.createControllerInputRouter(
      inputBindings,
      this.#keyboard,
      this.#pointer,
    );
    this.#onboarding = Chrome.createActiveEditorChrome(
      [
        this.#interactions.actions,
        this.#background,
        this.#chromeState,
        this.#textBindings.styles,
        options,
      ],
      [() => this.#input.activeTool, (tool) => this.#configureTool(tool)],
      [
        this.#interactions.menus,
        this.options.model,
        () => this.#selection.size,
        this.options.renderIcon,
      ],
      () => this.#scrollOwner,
    );
  }
  public readonly chromeProps = () =>
    Chrome.createActiveEditorChromeProps({
      state: [this.#chromeState, this.#textBindings.styles],
      activeTool: this.#input.activeTool,
      leftHanded: this.#leftHanded,
      onToolbarAction: this.#toolbarAction,
      ownerDocument: this.#ownerWindow.document,
      renderIcon: this.options.renderIcon,
      toolbarState: this.#onboarding.withTourPreview(this.toolbarState()),
      onboarding: this.#onboarding.invitation,
    });
  public dispose(): void {
    this.#textBindings.releaseInput();
    this.#textBindings.session.dispose();
    this.#pointer.dispose();
    this.#onboarding.dispose();
    this.#pendingSelection.cancel();
    this.#cursor.dispose();
    this.#textBindings.styles.dispose();
    this.#availability.setEnabled(false);
    this.#interactions.actions.dispose();
    this.#longPress.dispose();
    this.#interactions.menus.dispose();
    this.#keyboard.dispose();
    this.#interactions.handles.dispose();
    this.#interactions.preparedHistory.dispose();
    this.#historyTraversal.dispose();
    this.#penGuard.stop();
    this.#navigation.dispose();
    this.options.model.setGestureActive(false);
  }
  readonly handleContextMenu = (event: MouseEvent): void => this.#pointer.handleContextMenu(event);
  public handleKeyDown(event: KeyboardEvent): void {
    const handled = this.#availability.acceptsInput
      ? this.#keyboard.handleKeyDown(event)
      : this.#keyboard.handlePendingClipboardKeyDown(event);
    if (!handled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  public readonly handleDocumentKeyDown = (event: KeyboardEvent): boolean =>
    this.#availability.acceptsInput && this.#keyboard.handleDocumentKeyDown(event);
  readonly handlePointerCancel = (event: PointerEvent) => this.#pointer.handlePointerCancel(event);
  public readonly handlePointerBoundary = (pointerOver: boolean): void =>
    this.#keyboard.setPointerOver(pointerOver);
  readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.#textBindings.pointerDown(event)) {
      this.#pointer.handlePointerDown(event);
    }
  };
  readonly handlePointerMove = (event: PointerEvent) => this.#pointer.handlePointerMove(event);
  readonly handlePointerUp = (event: PointerEvent): void => this.#pointer.handlePointerUp(event);
  public preparePrimaryTouchStart = () => this.#routing.preparePrimaryTouchStart();
  public blocksNativeTouchScrolling = () => this.#routing.blocksNativeTouchScrolling();
  public recoverInterruptedTouch = () => this.#routing.recoverInterruptedTouch();
  public recoverTouchTerminal = (id: number) => this.#routing.recoverTouchTerminal(id);
  public handleToolbarAction(action: ToolbarAction, trigger?: HTMLButtonElement): void {
    InputConnections.dispatchControllerToolbarAction(action, trigger, {
      text: this.#textBindings.session,
      preparingTransform: () => this.#interactions.preparedHistory.preparingTransform,
      actions: this.#interactions.actions,
      availability: this.#availability,
      chromeState: this.#chromeState,
      menus: this.#interactions.menus,
      historyTraversal: this.#historyTraversal,
      configureTool: (tool) => this.#configureTool(tool),
      toggleFingerDrawing: () => {
        this.#input = this.#touchMode.toggle(this.#input);
      },
      onStateChanged: this.#onStateChanged,
      onLock: this.options.onLock,
    });
  }
  readonly handleLostPointerCapture = (event: PointerEvent) =>
    this.#captures.runIfOwned(event.pointerId, () => this.#pointer.handleLostPointerCapture(event));
  public handleNativeScroll = () => this.#routing.handleNativeScroll();
  public adoptSceneLayout = (layout: CursorLayout): void =>
    InputConnections.publishSceneLayout(layout, this.#cursor, this.#textBindings.session);
  public handleWheel = (event: WheelEvent) => this.#routing.handleWheel(event);
  public readonly handlePaste = (data: ClipboardData | null, surfaceOwned = false): boolean =>
    this.#keyboard.handlePaste(data, surfaceOwned);
  public readonly isActionAvailable = (action: ContextMenuAction): boolean =>
    this.#interactions.actions.isAvailable(action);
  public readonly executeAction = (action: ContextMenuAction): void =>
    InputConnections.executeAction(action, this.#textBindings.session, this.#interactions.actions);
  public setEnabled(enabled: boolean): void {
    this.#onboarding.setEnabled(enabled);
    if (!enabled) {
      this.#interactions.actions.cancelPendingConfirmation();
    }
    this.#availability.setEnabled(enabled);
  }
  public readonly setLayout = (mode: ToolbarLayoutStage): void => this.#chromeState.setLayout(mode);
  public readonly setZoom = (zoom: number): void => this.#navigation.setZoom(zoom);
  public applyResize = (update: ActiveEditorResizeUpdate) => this.#routing.applyResize(update);
  public readonly getViewState = (): ActiveEditorViewState => this.#navigation.getViewState();
  public readonly readResizeAnchor: ActiveEditorNavigation["readResizeAnchor"] = (box) =>
    this.#navigation.readResizeAnchor(box);
  public recordMarkdownHistory = () => this.#routing.recordMarkdownHistory();
  public readonly restoreViewState = (state: ActiveEditorViewState): boolean =>
    this.#navigation.restoreViewState(state);
  public transferScrollOwner(scrollOwner: Scrolling.BrowserScrollElement): boolean {
    if (scrollOwner === this.#scrollOwner) {
      return false;
    }
    this.#penGuard.stop();
    if (!this.#navigation.transferScrollOwner(scrollOwner)) {
      return false;
    }
    this.#scrollOwner = scrollOwner;
    return true;
  }
  public updateDeviceSettings(settings: ActiveEditorControllerOptions["deviceSettings"]): void {
    this.#onboarding.updateDismissed(settings.onboardingDismissed);
    const changed =
      settings.fingerDrawingEnabled !== this.#touchMode.available ||
      settings.leftHandedToolbar !== this.#leftHanded;
    this.#touchMode.updateAvailable(settings.fingerDrawingEnabled);
    this.#leftHanded = settings.leftHandedToolbar;
    this.#keyboard.updateShortcuts(settings.keyboardShortcuts);
    this.#input = EditorInput.reduceInput(this.#input, {
      type: "configure",
      deviceFingerDrawingEnabled: settings.fingerDrawingEnabled,
    }).state;
    if (changed) {
      this.#onStateChanged();
    }
  }
  public updateDrawingPreferences(settings: Helpers.DrawingPreferences): void {
    this.#snapping = structuredClone(settings.snapping);
    this.#holdToShape = structuredClone(settings.holdToShape);
    this.#interactions.actions.updateTextCopyPreference(settings.copyTextFieldsAsText);
  }
  public readonly toolbarState = (): ToolbarState =>
    Chrome.createActiveEditorToolbarState(
      [this.#interactions.actions, this.#availability, this.options.history],
      [this.#touchMode, this.#chromeState],
      [this.#input.activeTool, this.#selection.size > 0],
    );
  #beginPreview(start: GesturePreviewStart, options: ActiveEditorControllerOptions) {
    this.#pendingSelection.cancel();
    if (this.#chromeState.closeFlyout()) {
      this.#interactions.menus.closeToolbar();
    }
    const pageStart = { ...start, pointer: this.#navigation.pageSample(start.pointer) };
    return this.#interactions.coalesced.wrapProjected(
      createActiveEditorPreview(pageStart, {
        createText: (box) => {
          void this.#textBindings.session.create(box);
        },
        selectionSignal: this.#pendingSelection.signal,
        selectionGeometry: () => this.#interactions.handles.selectionGeometry(),
        editableSelection: () => this.#interactions.handles.editableSelection(),
        defaults: this.#textBindings.styles.defaults,
        ...(this.#holdToShape === undefined ? {} : { holdToShape: this.#holdToShape }),
        screenStart: start.pointer,
        isCurrent: () => this.#availability.attached,
        history: this.options.history,
        model: this.options.model,
        ownerWindow: this.#ownerWindow,
        workScheduler: this.options.workScheduler,
        onFeedback: options.onFeedback,
        pageToScreen: (point) => this.#navigation.localPointFromPage(point),
        pageToViewport: (point) => this.#navigation.screenPoint(point),
        viewportToPage: ({ x, y }) => this.#navigation.pagePoint({ clientX: x, clientY: y }),
        preparedHistory: this.#interactions.preparedHistory,
        renderer: this.options.renderer,
        sceneStore: this.options.sceneStore,
        selection: () => this.#selection,
        selectionFrames: this.#selectionFrames,
        selectionEdgeDrag: this.#selectionEdgeDrag,
        setSelection: (selection) => this.#setSelection(selection),
        snapping: this.#snapping,
        snappingInverted: () => this.#snappingInversion?.inverted ?? false,
        zoom: () => this.#navigation.zoom,
      }),
      (sample) => ({ ...this.#navigation.pageSample(sample), time: sample.time }),
    );
  }
  #configureTool(tool: EditorInput.EditorTool): void {
    const changed = this.#input.activeTool !== tool;
    this.#input = configureInputTool(this.#input, tool);
    const closedFlyout = this.#chromeState.closeFlyout();
    if (closedFlyout) {
      this.#interactions.menus.closeToolbar();
    }
    if (changed && !closedFlyout) {
      this.#onStateChanged();
    }
  }
  #cancelActiveGesture(): boolean {
    this.#pendingSelection.cancel();
    this.#snappingInversion = undefined;
    if (this.#input.interaction !== undefined || this.#input.consumedPointerIds.length > 0) {
      this.#dispatch({ type: "reset" });
      return true;
    }
    return cancelHandle(
      this.#interactions.handles,
      this.#captures,
      this.#navigation,
      this.#penGuard,
    );
  }
  #interruptForInput(): void {
    this.#pendingSelection.cancel();
    this.options.interruptLayoutForInput();
    this.#chromeState.closeFlyout();
    this.#interactions.menus.closeToolbar();
  }
  #createInteractions(options: ActiveEditorControllerOptions) {
    return Interactions.createActiveEditorInteractions({
      finishText: () => this.#textBindings.session.finish(),
      onHandleSettled: () => this.#textBindings?.handleInput.settled(),
      registerApplied: (...args) =>
        this.#textBindings?.session.registerProvisionalGeometryHistory(...args),
      reflowText: (...args) => this.#textBindings.session.reflow(...args),
      onPasteText: (source, invocation) =>
        this.#textBindings.session.create(
          { ...textPastePoint(invocation), width: 400 },
          source,
          false,
        ),
      controller: options,
      dispatchMove: (pointer) =>
        this.#dispatch(this.#interactions.coalesced.moveAction(pointer, this.#input)),
      history: this.options.history,
      isAttached: () => this.#availability.attached,
      isEnabled: () => this.#availability.acceptsInput,
      lastSessionPointer: () => this.#cursor.lastPagePointer,
      navigation: this.#navigation,
      onPasteCommitted: () => this.#configureTool("select"),
      onPendingChanged: (pending) => this.#availability.setPending(pending),
      ownerWindow: this.#ownerWindow,
      scrollOwner: () => this.#scrollOwner,
      selection: () => this.#selection,
      selectionFrames: this.#selectionFrames,
      setSelection: (selection) => this.#setSelection(selection),
      snapping: () => this.#snapping,
    });
  }
  #inputBindings(options: ActiveEditorControllerOptions): InputConnections.ControllerInputBindings {
    return {
      ...this.options,
      ...this.#interactions,
      activateElement: this.#textBindings.activateElement,
      geometry: [
        this.#interactions.handles,
        this.#selectionFrames,
        this.#interactions.preparedHistory,
      ],
      availability: this.#availability,
      beginPreview: (start) => this.#beginPreview(start, options),
      cancelActiveGesture: () => this.#cancelActiveGesture(),
      captures: this.#captures,
      chromeState: this.#chromeState,
      dispatch: (action) => this.#dispatch(action),
      hasStableGeometryGesture: () =>
        Interactions.hasStableGeometryGesture(this.#input, this.#interactions.handles),
      longPress: this.#longPress,
      longPressTarget: (pointerId) => this.#pointer.longPressTarget(pointerId),
      navigation: this.#navigation,
      onStateChanged: this.#onStateChanged,
      selection: () => this.#selection,
      setSelection: (selection) => this.#setSelection(selection),
      penGuard: this.#penGuard,
      scrollOwner: () => this.#scrollOwner,
      cursor: () => this.#cursor,
      getInput: () => this.#input,
      interruptForInput: () => this.#interruptForInput(),
      ownerWindow: this.#ownerWindow,
      selectionFrames: this.#selectionFrames,
      setSnappingInverted: (pointerId, inverted) => {
        this.#snappingInversion = resolveSnappingPointerOverride(
          this.#snappingInversion,
          pointerId,
          inverted,
        );
      },
    };
  }
  #dispatch(action: EditorInput.InputAction): void {
    if (action.type === "reset") {
      this.#pendingSelection.cancel();
    }
    const input = applyInputAction(
      this.#input,
      action,
      this.#gestures,
      this.options.model,
      this.#penGuard,
      this.#navigation,
    );
    const hasSelection = this.#selection.size > 0;
    this.#input = input.hasSelection === hasSelection ? input : { ...input, hasSelection };
    this.#cursor?.refresh();
  }
  #setSelection(selection: ReadonlySet<string>): void {
    this.#pendingSelection.cancel();
    if (selection === this.#selection) {
      return;
    }
    this.#keyboard?.cancelSelection();
    this.#interactions.preparedHistory.cancel();
    const same = Helpers.sameSelectionMembers(selection, this.#selection);
    if (!same) {
      this.#selectionFrames.reset();
    }
    this.#selection = same ? this.#selection : selection;
    this.#textBindings.styles.invalidateSelection();
    this.#input = { ...this.#input, hasSelection: selection.size > 0 };
    this.#interactions.handles.renderSelection();
    this.#onStateChanged();
  }
}

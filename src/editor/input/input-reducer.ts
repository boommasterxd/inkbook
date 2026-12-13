import {
  type ConfigureInputAction,
  type ContextMenuAction,
  ELEMENT_DRAG_THRESHOLD_PX,
  type InputAction,
  type InputEffect,
  type InputInteraction,
  type InputReduction,
  type InputState,
  type PinchInteraction,
  type PointerDownAction,
  type PointerMoveAction,
  SELECTED_MOUSE_DRAG_THRESHOLD_PX,
  TOUCH_AXIS_LOCK_THRESHOLD_PX,
  type TouchPendingInteraction,
} from "./input-types";
import {
  beginPinch,
  cancelInteraction,
  handleLongPress,
  handlePointerExit,
  updatePinch,
} from "./input-pointer-lifecycle";
import {
  beginPreview,
  combine,
  delta,
  distance,
  fingerDrawingEnabled,
  hasActiveNormalPen,
  interactionBase,
  isFinitePoint,
  isReservedContextPointer,
  isSecondaryNavigationPointer,
  isSingleTouch,
  isTouchInteraction,
  isUnsupportedToolPointer,
  longPressEffect,
  movementEffect,
  penRole,
  point,
  previewKind,
  sample,
  unchangedEffects,
  updateCurrent,
  usesTemporaryEraser,
  validPositive,
  withInteraction,
} from "./input-reducer-operations";
import { isValidPointerDown, isValidPointerSample } from "./pointer-validation";
import { handlePenModeChange } from "./input-pen-mode";

export function reduceInput(state: InputState, action: InputAction): InputReduction {
  switch (action.type) {
    case "configure":
      return configure(state, action);
    case "reset":
      return reset(state);
    case "context-menu":
      return openContextMenu(state, action);
    case "long-press":
      return handleLongPress(state, action);
    case "lost-pointer-capture":
    case "pointer-cancel":
    case "pointer-up":
      return handlePointerExit(state, action);
    case "pointer-down":
      return handlePointerDown(state, action);
    case "pointer-move":
      return handlePointerMove(state, action);
    case "pen-mode-change":
      return handlePenModeChange(state, action);
    default:
      throw new TypeError("Unsupported editor input action.");
  }
}

function reset(state: InputState): InputReduction {
  const releases: InputEffect[] = state.consumedPointerIds.map((pointerId) => ({
    type: "release-pointer",
    pointerId,
  }));
  if (state.interaction === undefined) {
    return { state: { ...state, consumedPointerIds: [] }, effects: releases };
  }
  const cancelled = cancelInteraction(state, state.interaction, false);
  return {
    state: { ...cancelled.state, consumedPointerIds: [] },
    effects: [...cancelled.effects, ...releases],
  };
}

function configure(state: InputState, action: ConfigureInputAction): InputReduction {
  const next = {
    ...state,
    activeTool: action.activeTool ?? state.activeTool,
    deviceFingerDrawingEnabled:
      action.deviceFingerDrawingEnabled ?? state.deviceFingerDrawingEnabled,
    toolbarFingerDrawingEnabled:
      action.toolbarFingerDrawingEnabled ?? state.toolbarFingerDrawingEnabled,
    hasSelection: action.hasSelection ?? state.hasSelection,
    zoom: validPositive(action.zoom) ? action.zoom : state.zoom,
    fitZoom: validPositive(action.fitZoom) ? action.fitZoom : state.fitZoom,
  };
  return unchangedEffects(next);
}

function openContextMenu(state: InputState, action: ContextMenuAction): InputReduction {
  if (state.interaction !== undefined || !isFinitePoint(action)) {
    return unchangedEffects(state);
  }
  const effects: InputEffect[] = [];
  if (action.source === "pointer" && action.target !== undefined && !action.target.isSelected) {
    effects.push({
      type: "select-element",
      elementId: action.target.elementId,
      mode: "replace",
    });
  }
  effects.push({
    type: "open-context-menu",
    source: action.source,
    position: point(action),
  });
  return { state, effects };
}

function handlePointerDown(state: InputState, action: PointerDownAction): InputReduction {
  if (!isValidPointerDown(action) || state.consumedPointerIds.includes(action.pointerId)) {
    return unchangedEffects(state);
  }
  if (action.pointerType === "touch" && hasActiveNormalPen(state.interaction)) {
    return unchangedEffects(state);
  }
  if (action.pointerType === "pen" && isTouchInteraction(state.interaction)) {
    const cancelled = cancelInteraction(state, state.interaction, true);
    return combine(cancelled, startSinglePointer(cancelled.state, action));
  }
  if (action.pointerType === "touch" && isSingleTouch(state.interaction)) {
    return beginPinch(state, state.interaction, action);
  }
  if (state.interaction === undefined && isSecondaryNavigationPointer(action)) {
    return withInteraction(
      state,
      {
        ...interactionBase(action, state.activeTool, state.activeTool, false),
        phase: "secondary-pending",
        ...(action.target === undefined ? {} : { target: action.target }),
      },
      [{ type: "capture-pointer", pointerId: action.pointerId }],
    );
  }
  if (state.interaction !== undefined || isReservedContextPointer(action)) {
    return unchangedEffects(state);
  }
  if (isUnsupportedToolPointer(action)) {
    return unchangedEffects(state);
  }
  return startSinglePointer(state, action);
}

function startSinglePointer(state: InputState, action: PointerDownAction): InputReduction {
  const temporaryEraser = state.activeTool !== "select" && usesTemporaryEraser(action);
  const tool = temporaryEraser ? "eraser" : state.activeTool;
  const selectionCleared = shouldClearSelectionAtPointerDown(state, action, tool);
  const inputState = selectionCleared ? { ...state, hasSelection: false } : state;
  const base = interactionBase(action, tool, state.activeTool, temporaryEraser);
  const capture: InputEffect[] = [{ type: "capture-pointer", pointerId: action.pointerId }];
  if (selectionCleared) {
    capture.push({ type: "clear-selection" });
  }
  if (temporaryEraser) {
    capture.push({ type: "activate-temporary-eraser", previousTool: state.activeTool });
  }
  if (!temporaryEraser && action.target?.isSelected === true) {
    return startElementMove(inputState, base, action.target.elementId, capture);
  }
  if (action.pointerType === "touch" && action.target !== undefined) {
    const interaction: TouchPendingInteraction = {
      ...base,
      phase: "touch-pending",
      longPressScheduled: true,
      target: action.target,
    };
    capture.push(longPressEffect(action.pointerId));
    return withInteraction(inputState, interaction, capture);
  }
  if (action.pointerType === "touch" && (tool === "select" || !fingerDrawingEnabled(state))) {
    const interaction: InputInteraction = {
      ...base,
      phase: "touch-pending",
      longPressScheduled: true,
    };
    capture.push(longPressEffect(action.pointerId));
    return withInteraction(inputState, interaction, capture);
  }
  if (tool === "select") {
    return withInteraction(
      inputState,
      {
        ...base,
        phase: "select-pending",
        longPressScheduled: scheduleLongPress(base, capture),
        ...(action.target === undefined ? {} : { target: action.target }),
      },
      capture,
    );
  }
  const phase = tool === "eraser" ? "eraser-gesture" : "tool-gesture";
  const interaction: InputInteraction = { ...base, phase, previewStarted: true };
  capture.push({
    type: "begin-preview",
    kind: phase,
    tool,
    pointer: sample(action),
    additive: false,
  });
  return withInteraction(inputState, interaction, capture);
}

function shouldClearSelectionAtPointerDown(
  state: InputState,
  action: PointerDownAction,
  tool: InputState["activeTool"],
): boolean {
  if (
    !state.hasSelection ||
    (action.shift && tool === "select") ||
    action.target?.isSelected === true ||
    (action.pointerType === "touch" && action.target !== undefined)
  ) {
    return false;
  }
  if (tool === "select") {
    return false;
  }
  if (action.pointerType === "touch") {
    return fingerDrawingEnabled(state);
  }
  return (
    action.button === 0 &&
    action.buttons === 1 &&
    !action.controlOrMeta &&
    penRole(action) === "normal"
  );
}

function startElementMove(
  state: InputState,
  base: ReturnType<typeof interactionBase>,
  elementId: string,
  effects: InputEffect[],
): InputReduction {
  const interaction: InputInteraction = {
    ...base,
    phase: "element-move",
    elementId,
    longPressScheduled: scheduleLongPress(base, effects),
  };
  return withInteraction(state, interaction, effects);
}

function scheduleLongPress(
  base: ReturnType<typeof interactionBase>,
  effects: InputEffect[],
): boolean {
  if (base.pointerType !== "touch" && (base.pointerType !== "pen" || base.penRole !== "normal")) {
    return false;
  }
  effects.push(longPressEffect(base.pointerId));
  return true;
}

function handlePointerMove(state: InputState, action: PointerMoveAction): InputReduction {
  if (
    !isValidPointerSample(action) ||
    (action.maximumMovement !== undefined &&
      (!Number.isFinite(action.maximumMovement) || action.maximumMovement < 0)) ||
    state.consumedPointerIds.includes(action.pointerId)
  ) {
    return unchangedEffects(state);
  }
  const { interaction } = state;
  if (interaction === undefined) {
    return unchangedEffects(state);
  }
  if (interaction.phase === "pinch") {
    return updatePinch(state, interaction, action);
  }
  if (interaction.pointerId !== action.pointerId) {
    return unchangedEffects(state);
  }
  if (interaction.phase === "touch-pending") {
    return movePendingTouch(state, interaction, action);
  }
  if (interaction.phase === "secondary-pending") {
    return movePendingSecondary(state, interaction, action);
  }
  if (interaction.phase === "select-pending") {
    const movement = Math.max(
      distance(delta(interaction.start, action)),
      action.maximumMovement ?? 0,
    );
    if (movement <= ELEMENT_DRAG_THRESHOLD_PX) {
      return updateCurrent(state, interaction, action, []);
    }
    const clearsSelection = state.hasSelection && !interaction.shift;
    const moved = movePreview(
      clearsSelection ? { ...state, hasSelection: false } : state,
      { ...interaction, phase: "lasso" },
      action,
    );
    return clearsSelection
      ? { state: moved.state, effects: [{ type: "clear-selection" }, ...moved.effects] }
      : moved;
  }
  if (interaction.phase === "note-scroll" || interaction.phase === "page-pan") {
    return moveNavigation(state, interaction, action);
  }
  return movePreview(state, interaction, action);
}

function movePendingTouch(
  state: InputState,
  interaction: TouchPendingInteraction,
  action: PointerMoveAction,
): InputReduction {
  const total = delta(interaction.start, action);
  if (distance(total) <= TOUCH_AXIS_LOCK_THRESHOLD_PX) {
    return updateCurrent(state, interaction, action, []);
  }
  const horizontal = Math.abs(total.x) > Math.abs(total.y);
  const phase = horizontal ? "page-pan" : "note-scroll";
  const movement = movementEffect(phase, delta(interaction.current, action));
  const changed: InputInteraction =
    phase === "page-pan"
      ? {
          ...interaction,
          phase: "page-pan",
          current: point(action),
          longPressScheduled: false,
        }
      : {
          ...interaction,
          phase: "note-scroll",
          current: point(action),
          longPressScheduled: false,
        };
  return withInteraction(state, changed, [
    { type: "cancel-long-press", pointerId: action.pointerId },
    movement,
  ]);
}

function moveNavigation(
  state: InputState,
  interaction: Exclude<InputInteraction, PinchInteraction>,
  action: PointerMoveAction,
): InputReduction {
  const movement = delta(interaction.current, action);
  const effect: InputEffect =
    interaction.phase === "page-pan" && interaction.axis === "vertical"
      ? { type: "pan-page", screenDeltaX: 0, screenDeltaY: movement.y }
      : movementEffect(interaction.phase, movement);
  return updateCurrent(state, interaction, action, [effect]);
}

function movePendingSecondary(
  state: InputState,
  interaction: Extract<InputInteraction, { phase: "secondary-pending" }>,
  action: PointerMoveAction,
): InputReduction {
  const total = delta(interaction.start, action);
  if (Math.max(distance(total), action.maximumMovement ?? 0) <= ELEMENT_DRAG_THRESHOLD_PX) {
    return updateCurrent(state, interaction, action, []);
  }
  const direction = delta(interaction.start, action.secondaryAxisPoint ?? action);
  const axis = Math.abs(direction.x) > Math.abs(direction.y) ? "horizontal" : "vertical";
  return moveNavigation(state, { ...interaction, phase: "page-pan", axis }, action);
}

function movePreview(
  state: InputState,
  interaction: Exclude<InputInteraction, PinchInteraction>,
  action: PointerMoveAction,
): InputReduction {
  const kind = previewKind(interaction);
  if (kind === undefined) {
    return unchangedEffects(state);
  }
  const movement = Math.max(
    distance(delta(interaction.start, action)),
    action.maximumMovement ?? 0,
  );
  const needsThreshold = kind === "element-move" || kind === "lasso";
  const threshold =
    kind === "element-move" && interaction.pointerType === "mouse"
      ? SELECTED_MOUSE_DRAG_THRESHOLD_PX
      : ELEMENT_DRAG_THRESHOLD_PX;
  if (needsThreshold && !interaction.previewStarted && movement <= threshold) {
    return updateCurrent(state, interaction, action, []);
  }
  const effects: InputEffect[] = [];
  if (interaction.longPressScheduled) {
    effects.push({ type: "cancel-long-press", pointerId: interaction.pointerId });
  }
  if (!interaction.previewStarted) {
    effects.push(beginPreview(interaction, action));
    effects.push({ type: "update-preview", kind, pointer: sample(action) });
  } else {
    effects.push({ type: "update-preview", kind, pointer: sample(action) });
  }
  const next = {
    ...interaction,
    current: point(action),
    previewStarted: true,
    longPressScheduled: false,
  };
  return withInteraction(state, next, effects);
}

import { registerKeyboardPress, registerOwnedMotionPress } from "./keyboard-press";

interface GestureState {
  hovering: boolean;
  keyPressing: boolean;
  pointerId: number | undefined;
}

export function bindOwnerGestures(
  element: HTMLButtonElement,
  disabled: boolean,
  publish: (state: { local: boolean; gesture: string; hovering: boolean }) => void,
  local: boolean,
): (() => void) | undefined {
  const state: GestureState = { hovering: false, keyPressing: false, pointerId: undefined };
  const update = (): void => {
    const { hovering, keyPressing, pointerId } = state;
    const resting = hovering ? "hover" : "rest";
    publish({
      local,
      hovering,
      gesture: pointerId !== undefined || keyPressing ? "press" : resting,
    });
  };
  update();
  if (disabled) {
    return undefined;
  }
  const stopKeyboard = registerKeyboardPress(
    element,
    () => {
      if (element.disabled) {
        return undefined;
      }
      state.keyPressing = true;
      update();
      return () => {
        state.keyPressing = false;
        update();
      };
    },
    local,
  );
  const stopPointer = local
    ? bindLocalPointerGestures(element, state, update)
    : registerOwnedMotionPress([element], (_, event) => {
        if (element.disabled) {
          return undefined;
        }
        state.pointerId = event.pointerId;
        update();
        return () => {
          state.pointerId = undefined;
          update();
        };
      });
  return () => {
    stopKeyboard();
    stopPointer();
  };
}

function bindLocalPointerGestures(
  element: HTMLButtonElement,
  state: GestureState,
  update: () => void,
): () => void {
  const ownerWindow = element.ownerDocument.defaultView!;
  const enter = (event: PointerEvent): void => {
    if (element.disabled) {
      return;
    }
    if (event.pointerType !== "touch") {
      state.hovering = true;
      update();
    }
  };
  const leave = (): void => {
    state.hovering = false;
    update();
  };
  const down = (event: PointerEvent): void => {
    if (element.disabled || event.button !== 0 || !event.isPrimary) {
      return;
    }
    state.pointerId = event.pointerId;
    if (event.pointerType === "touch") {
      state.hovering = false;
    }
    update();
  };
  const end = (event: PointerEvent): void => {
    if (state.pointerId === event.pointerId) {
      state.pointerId = undefined;
      if (event.type !== "pointerup") {
        state.hovering = false;
      }
      update();
    }
  };
  const blur = (): void => {
    state.pointerId = undefined;
    state.keyPressing = false;
    state.hovering = false;
    update();
  };
  element.addEventListener("pointerenter", enter);
  element.addEventListener("pointerleave", leave);
  element.addEventListener("pointerdown", down);
  element.addEventListener("lostpointercapture", end);
  element.addEventListener("blur", blur);
  ownerWindow.addEventListener("pointerup", end);
  ownerWindow.addEventListener("pointercancel", end);
  ownerWindow.addEventListener("blur", blur);
  ownerWindow.addEventListener("pagehide", blur);
  return () => {
    element.removeEventListener("pointerenter", enter);
    element.removeEventListener("pointerleave", leave);
    element.removeEventListener("pointerdown", down);
    element.removeEventListener("lostpointercapture", end);
    element.removeEventListener("blur", blur);
    ownerWindow.removeEventListener("pointerup", end);
    ownerWindow.removeEventListener("pointercancel", end);
    ownerWindow.removeEventListener("blur", blur);
    ownerWindow.removeEventListener("pagehide", blur);
  };
}

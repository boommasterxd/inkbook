import { type ChangeMenuColor, createMenuColorAnimator } from "./menu-choice-motion";
import {
  registerKeyboardPress,
  registerOwnedMotionPress,
} from "../../../rendering/motion/keyboard-press";

import { hover } from "motion";
import { observeMenuMotionPreference } from "./menu-motion";
import { registerBackgroundChoiceMotion } from "./background-choice-motion";
import { registerMenuSwitchFeedback } from "./menu-switch-feedback";

const MENU_FEEDBACK_SELECTOR =
  ".inkbook-adaptive-panel-back, .inkbook-owned-menu-item[tabindex], .inkbook-menu-choice, .inkbook-menu-stepper-button, .inkbook-menu-background-choice, .inkbook-dialog-actions button, .inkbook-import-actions button, .inkbook-import-history-row, .inkbook-import-page-button, .inkbook-import-history-retry, .inkbook-import-open-note, .inkbook-shortcut-icon-button, .inkbook-shortcut-recorder, .inkbook-shortcuts-group-reset, .inkbook-font-import-action, .inkbook-font-import-dropzone, .inkbook-width-warning-button, .inkbook-image-import-source, .inkbook-image-import-page-action, .inkbook-image-import-thumbnail-preview, .inkbook-image-import-tool";

interface MenuChoiceController {
  readonly items: () => readonly HTMLElement[];
  readonly refresh: (items: ReadonlySet<HTMLElement>) => void;
  readonly itemAt: (target: EventTarget | null) => HTMLElement | undefined;
  readonly change: ChangeMenuColor;
  readonly moveHover: (event: PointerEvent) => void;
  readonly finishHover: () => void;
  readonly onFocusIn: (event: FocusEvent) => void;
  readonly onFocusOut: (event: FocusEvent) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly onPointerDown: () => void;
  readonly onDisabled: (item: HTMLElement) => void;
  readonly finish: () => void;
  readonly dispose: () => void;
}

interface MenuChoiceItems {
  hovered: HTMLElement | undefined;
  pressed: HTMLElement | undefined;
  keyboardFocus: HTMLElement | undefined;
}

export interface MenuFeedbackRegistration {
  (): void;
  /** Refresh visual state after an owner updates native controls without user input. */
  refresh(): void;
}

function createMenuChoiceController(
  root: HTMLElement,
  anchor: HTMLElement,
  ownerWindow: Window,
): MenuChoiceController {
  const { itemAt, items } = menuItems(root);
  const active: MenuChoiceItems = {
    hovered: undefined,
    pressed: undefined,
    keyboardFocus: undefined,
  };
  let keyboardNavigation = false;
  const motion = createMenuColorAnimator(
    root,
    anchor,
    ownerWindow,
    (item) => item === active.hovered || item === active.keyboardFocus || item === active.pressed,
  );
  const update: ChangeMenuColor = (item, color) =>
    motion.change(
      item,
      item !== undefined && item === active.pressed ? "var(--interactive-hover)" : color,
    );
  const change: ChangeMenuColor = (item, color) => {
    active.pressed = color === "var(--interactive-hover)" ? item : undefined;
    update(item, color);
  };
  const setHover = (next: HTMLElement | undefined): void => {
    if (next === active.hovered) {
      return;
    }
    const previous = active.hovered;
    active.hovered = next;
    update(previous);
    update(next, "var(--background-modifier-hover)");
  };
  const onFocusIn = (event: FocusEvent): void => {
    const item = itemAt(event.target);
    if (item === undefined) {
      return;
    }
    active.keyboardFocus =
      keyboardNavigation || root.closest('[data-inkbook-keyboard-navigation="true"]') !== null
        ? item
        : undefined;
    if (active.keyboardFocus !== undefined) {
      update(item, "var(--background-modifier-hover)");
    }
  };
  const onFocusOut = (event: FocusEvent): void => {
    const item = itemAt(event.target);
    if (active.keyboardFocus === item) {
      active.keyboardFocus = undefined;
    }
    if (active.pressed === item) {
      active.pressed = undefined;
    }
    update(item);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isNavigationKey(event.key)) {
      keyboardNavigation = true;
    }
  };
  const onPointerDown = (): void => {
    keyboardNavigation = false;
    const previous = active.keyboardFocus;
    active.keyboardFocus = undefined;
    update(previous);
  };
  return {
    items,
    refresh: (currentItems) => {
      clearActiveItems(active, (item) => !currentItems.has(item));
      motion.refresh(currentItems);
    },
    itemAt,
    change,
    moveHover: (event) => {
      if (event.pointerType !== "touch") {
        setHover(itemAt(event.target));
      }
    },
    finishHover: () => setHover(undefined),
    onFocusIn,
    onFocusOut,
    onKeyDown,
    onPointerDown,
    onDisabled: (item) => {
      if (!item.matches(":disabled, [aria-disabled='true']")) {
        return;
      }
      clearActiveItems(active, (current) => current === item);
      update(item);
    },
    finish: motion.finish,
    dispose: motion.dispose,
  };
}

function isNavigationKey(key: string): boolean {
  return key === "Tab" || key.startsWith("Arrow") || key === "Home" || key === "End";
}

function clearActiveItems(
  active: MenuChoiceItems,
  shouldClear: (item: HTMLElement) => boolean,
): void {
  for (const key of ["hovered", "pressed", "keyboardFocus"] as const) {
    const item = active[key];
    if (item !== undefined && shouldClear(item)) {
      active[key] = undefined;
    }
  }
}

function registerMenuChoiceFeedback(
  root: HTMLElement,
  ownerWindow: Window,
  state: MenuChoiceController,
) {
  const { defaultView } = root.ownerDocument;
  const observerConstructor = defaultView?.MutationObserver ?? MutationObserver;
  const HtmlElement = defaultView?.HTMLElement ?? HTMLElement;
  const observer = new observerConstructor((records) => {
    for (const record of records) {
      if (record.target instanceof HtmlElement) {
        state.onDisabled(record.target);
      }
    }
  });
  observer.observe(root, {
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "aria-disabled"],
  });
  root.ownerDocument.addEventListener("keydown", state.onKeyDown, true);
  root.addEventListener("pointerdown", state.onPointerDown);
  root.addEventListener("focusin", state.onFocusIn);
  root.addEventListener("focusout", state.onFocusOut);
  root.addEventListener("pointerover", state.moveHover);
  const popout = ownerWindow !== window;
  const leaveHover = popout
    ? registerOwnedWindowHover(root, state.finishHover)
    : hover([root], () => state.finishHover);
  const stopWindowPress = popout
    ? registerOwnedWindowPress(root, ownerWindow, state.itemAt, state.change)
    : undefined;
  const presses = new Map<HTMLElement, () => void>();
  const refresh = (): void => {
    const items = new Set(state.items());
    for (const [item, stop] of presses) {
      if (items.has(item)) {
        continue;
      }
      stop();
      presses.delete(item);
    }
    state.refresh(items);
    if (popout) {
      return;
    }
    for (const item of items) {
      if (presses.has(item)) {
        continue;
      }
      presses.set(
        item,
        registerOwnedMotionPress([item], (_, event) => {
          const pressed = state.itemAt(event.target);
          if (pressed === undefined) {
            return undefined;
          }
          state.change(pressed, "var(--interactive-hover)");
          return () => {
            if (root.contains(pressed)) {
              state.change(pressed);
            }
          };
        }),
      );
    }
  };
  refresh();
  const leaveKeyboard = registerKeyboardPress(
    root,
    (event) => {
      const current = state.itemAt(event.target);
      if (current === undefined) {
        return undefined;
      }
      state.change(current, "var(--interactive-hover)");
      return () => state.change(current);
    },
    popout,
  );
  const dispose = (): void => {
    observer.disconnect();
    leaveKeyboard();
    leaveHover();
    stopWindowPress?.();
    for (const stop of presses.values()) {
      stop();
    }
    presses.clear();
    root.removeEventListener("pointerover", state.moveHover);
    root.ownerDocument.removeEventListener("keydown", state.onKeyDown, true);
    root.removeEventListener("pointerdown", state.onPointerDown);
    root.removeEventListener("focusin", state.onFocusIn);
    root.removeEventListener("focusout", state.onFocusOut);
    state.dispose();
  };
  return { refresh, dispose };
}

/** Menu-owned Motion gestures and theme-aware state changes. */
export function registerMenuFeedback(
  root: HTMLElement,
  anchor: HTMLElement,
  ownerWindow: Window,
): MenuFeedbackRegistration {
  root.dataset.inkbookFeedbackOwner = "true";
  const choices = createMenuChoiceController(root, anchor, ownerWindow);
  const choiceFeedback = registerMenuChoiceFeedback(root, ownerWindow, choices);
  const switches = registerMenuSwitchFeedback(root, anchor, ownerWindow);
  const backgrounds = registerBackgroundChoiceMotion(root, anchor, ownerWindow);
  const releasePreference = observeMenuMotionPreference(anchor, ownerWindow, () => {
    choices.finish();
    switches.finish();
    backgrounds.finish();
  });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    releasePreference();
    choiceFeedback.dispose();
    switches.dispose();
    backgrounds.dispose();
    delete root.dataset.inkbookFeedbackOwner;
  };
  return Object.assign(dispose, {
    refresh: () => {
      if (disposed) {
        return;
      }
      choiceFeedback.refresh();
      switches.refresh();
    },
  });
}

/** Motion gestures bind release to the main window; pop-outs need their owning window. */
function registerOwnedWindowHover(root: HTMLElement, finish: () => void): () => void {
  const onLeave = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      finish();
    }
  };
  root.addEventListener("pointerleave", onLeave);
  return () => {
    root.removeEventListener("pointerleave", onLeave);
  };
}

function registerOwnedWindowPress(
  root: HTMLElement,
  ownerWindow: Window,
  itemAt: (target: EventTarget | null) => HTMLElement | undefined,
  change: (item: HTMLElement | undefined, color?: string) => void,
): () => void {
  let pointerId: number | undefined;
  let pressed: HTMLElement | undefined;
  const finish = (): void => {
    pointerId = undefined;
    ownerWindow.removeEventListener("pointerup", release, true);
    ownerWindow.removeEventListener("pointercancel", release, true);
    ownerWindow.removeEventListener("blur", finish);
    ownerWindow.removeEventListener("pagehide", finish);
    change(pressed);
    pressed = undefined;
  };
  const release = (event: PointerEvent): void => {
    if (pointerId === event.pointerId) {
      finish();
    }
  };
  const down = (event: PointerEvent): void => {
    if (pointerId !== undefined || !event.isPrimary || event.button !== 0) {
      return;
    }
    pressed = itemAt(event.target);
    if (pressed === undefined) {
      return;
    }
    ({ pointerId } = event);
    change(pressed, "var(--interactive-hover)");
    ownerWindow.addEventListener("pointerup", release, true);
    ownerWindow.addEventListener("pointercancel", release, true);
    ownerWindow.addEventListener("blur", finish);
    ownerWindow.addEventListener("pagehide", finish);
  };
  root.addEventListener("pointerdown", down);
  return () => {
    root.removeEventListener("pointerdown", down);
    finish();
  };
}

function menuItems(root: HTMLElement) {
  const { defaultView } = root.ownerDocument;
  const DomElement = defaultView?.Element ?? Element;
  const HtmlElement = defaultView?.HTMLElement ?? HTMLElement;
  const owns = (item: HTMLElement): boolean =>
    item.closest("[data-inkbook-feedback-owner]") === root;
  const itemAt = (target: EventTarget | null): HTMLElement | undefined => {
    if (!(target instanceof DomElement)) {
      return undefined;
    }
    const item = target.closest(MENU_FEEDBACK_SELECTOR);
    return item instanceof HtmlElement &&
      owns(item) &&
      !item.matches(":disabled, [aria-disabled='true']")
      ? item
      : undefined;
  };
  const items = (): readonly HTMLElement[] => {
    const choices = [...root.querySelectorAll<HTMLElement>(MENU_FEEDBACK_SELECTOR)];
    if (root.matches(MENU_FEEDBACK_SELECTOR)) {
      choices.unshift(root);
    }
    return choices.filter(owns);
  };
  return { itemAt, items };
}

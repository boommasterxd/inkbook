import { effectiveTransitionDuration } from "../../runtime/effective-motion";
import { playMenuMotion } from "./menu-motion";

export type ChangeMenuColor = (item: HTMLElement | undefined, color?: string) => void;

const PAINT_PROPERTIES = ["background-color", "border-color", "color"] as const;
const CHOICE_SELECTOR = ".inkbook-menu-choice";
const PAINT_SELECTOR = `${CHOICE_SELECTOR}, .inkbook-shortcut-recorder`;
type Paint = Readonly<Record<(typeof PAINT_PROPERTIES)[number], string>>;
type InlinePaint = Readonly<Record<keyof Paint, { value: string; priority: string }>>;

/** Selection and gestures share one retained paint target, including interrupted changes. */
export function createMenuColorAnimator(
  root: HTMLElement,
  anchor: HTMLElement,
  ownerWindow: Window,
  isActive: (item: HTMLElement) => boolean,
) {
  const active = new Map<HTMLElement, () => void>();
  const originals = new Map<HTMLElement, InlinePaint>();
  const restore = (item: HTMLElement): void => restorePaint(item, originals.get(item));
  const remember = (item: HTMLElement): void => {
    if (originals.has(item)) {
      return;
    }
    originals.set(item, readInlinePaint(item));
  };
  const change: ChangeMenuColor = (item, color) => {
    if (item === undefined) {
      return;
    }
    if (item.matches(":disabled, [aria-disabled='true']")) {
      // Preparation can hide a disabled control before a native finish event fires.
      if (originals.has(item)) {
        active.get(item)?.();
        active.delete(item);
        restore(item);
        delete item.dataset.inkbookMenuGesture;
        syncPaintState(item);
      }
      return;
    }
    const current = readPaint(ownerWindow, item);
    remember(item);
    active.get(item)?.();
    restore(item);
    syncPaintState(item);
    if (color !== undefined || isActive(item)) {
      item.dataset.inkbookMenuGesture = color === "var(--interactive-hover)" ? "press" : "hover";
    } else {
      delete item.dataset.inkbookMenuGesture;
    }
    const target = readPaint(ownerWindow, item);
    active.set(
      item,
      playMenuMotion(
        item,
        {
          backgroundColor: [current["background-color"], target["background-color"]],
          borderColor: [current["border-color"], target["border-color"]],
          color: [current.color, target.color],
        },
        effectiveTransitionDuration(anchor, ownerWindow, "toolActiveState"),
        () => restore(item),
      ),
    );
  };
  const forget = (item: HTMLElement): void => {
    active.get(item)?.();
    active.delete(item);
    restore(item);
    originals.delete(item);
    delete item.dataset.inkbookMenuGesture;
    delete item.dataset.inkbookChoiceState;
    delete item.dataset.inkbookRecordingState;
  };
  const observer = observeSelection(root, change);
  return {
    change,
    refresh: (items: ReadonlySet<HTMLElement>): void => {
      for (const item of originals.keys()) {
        if (!items.has(item)) {
          forget(item);
        }
      }
      for (const item of items) {
        if (!item.matches(PAINT_SELECTOR) || originals.has(item)) {
          continue;
        }
        remember(item);
        syncPaintState(item);
      }
    },
    finish: () => {
      for (const [item, stop] of active) {
        stop();
        restore(item);
      }
      active.clear();
    },
    dispose: () => {
      observer.disconnect();
      for (const item of originals.keys()) {
        forget(item);
      }
    },
  };
}

/** Keep the previously painted state until the immediate semantic update can be animated. */
function syncPaintState(item: HTMLElement): void {
  if (item.matches(CHOICE_SELECTOR)) {
    item.dataset.inkbookChoiceState =
      item.getAttribute("aria-pressed") === "true" ? "selected" : "unselected";
  } else if (item.matches(".inkbook-shortcut-recorder")) {
    item.dataset.inkbookRecordingState = item.dataset.recording === "true" ? "true" : "false";
  }
}

function readPaint(ownerWindow: Window, item: HTMLElement): Paint {
  const style = ownerWindow.getComputedStyle(item);
  return {
    "background-color": style.backgroundColor,
    "border-color": style.borderColor,
    color: style.color,
  };
}

function readInlinePaint(item: HTMLElement): InlinePaint {
  const read = (property: keyof Paint) => ({
    value: item.style.getPropertyValue(property),
    priority: item.style.getPropertyPriority(property),
  });
  return {
    "background-color": read("background-color"),
    "border-color": read("border-color"),
    color: read("color"),
  };
}

function restorePaint(item: HTMLElement, original: InlinePaint | undefined): void {
  for (const property of PAINT_PROPERTIES) {
    const stored = original?.[property];
    if (stored?.value) {
      item.style.setProperty(property, stored.value, stored.priority);
    } else {
      item.style.removeProperty(property);
    }
  }
}

function observeSelection(root: HTMLElement, change: ChangeMenuColor): MutationObserver {
  const { defaultView } = root.ownerDocument;
  const observerConstructor = defaultView?.MutationObserver ?? MutationObserver;
  const HtmlElement = defaultView?.HTMLElement ?? HTMLElement;
  const observer = new observerConstructor((records) => {
    for (const item of new Set(records.map((record) => record.target))) {
      if (
        item instanceof HtmlElement &&
        item.matches(PAINT_SELECTOR) &&
        item.closest("[data-inkbook-feedback-owner]") === root
      ) {
        change(item);
      }
    }
  });
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["aria-pressed", "data-recording"],
    subtree: true,
  });
  return observer;
}

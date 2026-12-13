/** Owns explicit keyboard-navigation feedback independently of browser focus heuristics. */
export function registerFocusNavigation(root: HTMLElement, initial = false): () => void {
  const document = root.ownerDocument;
  // Observe contact before the canvas boundary consumes touch and pen events.
  const pointerOwner = document.defaultView ?? document;
  const setNavigation = (enabled: boolean): void => {
    const value = String(enabled);
    if (root.dataset.inkbookKeyboardNavigation !== value) {
      root.dataset.inkbookKeyboardNavigation = value;
    }
  };
  const pointer = (event: Event): void => {
    // Motion's keyboard press has no pointer type.
    if ("pointerType" in event && event.pointerType) {
      setNavigation(false);
    }
  };
  const keyboard = (event: KeyboardEvent): void => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key === "Tab") {
      setNavigation(true);
      return;
    }
    const { target } = event;
    const navigable =
      document.defaultView !== null &&
      target instanceof document.defaultView.Element &&
      root.contains(target) &&
      target.closest('[role="toolbar"], .inkbook-adaptive-panel') !== null;
    if (navigable && /^(?:Arrow(?:Up|Down|Left|Right)|Home|End)$/.test(event.key)) {
      setNavigation(true);
    }
  };
  setNavigation(initial);
  document.addEventListener("keydown", keyboard, true);
  pointerOwner.addEventListener("pointerdown", pointer, true);
  return () => {
    document.removeEventListener("keydown", keyboard, true);
    pointerOwner.removeEventListener("pointerdown", pointer, true);
    delete root.dataset.inkbookKeyboardNavigation;
  };
}

/** Cycles a modal surface's current controls without letting Tab reach the host. */
export function cycleModalFocus(event: KeyboardEvent, focusable: readonly HTMLElement[]): void {
  if (event.key !== "Tab" || event.defaultPrevented || focusable.length === 0) {
    return;
  }
  const active = focusable[0]?.ownerDocument.activeElement;
  const index = focusable.findIndex((element) => element === active);
  const next = event.shiftKey
    ? focusable[(index <= 0 ? focusable.length : index) - 1]
    : focusable[(index + 1) % focusable.length];
  event.preventDefault();
  next?.focus();
}

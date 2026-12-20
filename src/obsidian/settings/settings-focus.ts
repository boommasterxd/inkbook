export function focusedSettingsElement(document: Document): HTMLElement | SVGElement | null {
  const { activeElement, defaultView } = document;
  return defaultView && supportsFocus(activeElement) ? activeElement : null;
}

/** Adopted settings controls can retain the constructor of their original window. */
function supportsFocus(element: Element | null): element is HTMLElement | SVGElement {
  return element !== null && "focus" in element && typeof element.focus === "function";
}

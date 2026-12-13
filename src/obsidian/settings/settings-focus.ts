export function focusedSettingsElement(document: Document): HTMLElement | SVGElement | null {
  const { activeElement, defaultView } = document;
  if (
    defaultView !== null &&
    (activeElement instanceof defaultView.HTMLElement ||
      activeElement instanceof defaultView.SVGElement)
  ) {
    return activeElement;
  }
  return null;
}

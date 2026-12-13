export function eventPathHasClass(event: Event, surface: HTMLElement, className: string): boolean {
  const ownerWindow = surface.ownerDocument.defaultView;
  return (
    ownerWindow !== null &&
    event
      .composedPath()
      .some(
        (candidate) =>
          candidate instanceof ownerWindow.Element && candidate.classList.contains(className),
      )
  );
}

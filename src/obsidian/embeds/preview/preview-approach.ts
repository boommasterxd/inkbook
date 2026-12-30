import { DEFAULT_SCROLL_PRELOAD_MARGIN_PX } from "../../../domain/settings/types";

/** Admit the first ordinary preview near the viewport. Keep it warm on return trips. */
export function observePreviewApproach(button: HTMLElement, admit: () => void): () => void {
  const Observer = button.ownerDocument.defaultView?.IntersectionObserver;
  if (Observer === undefined) {
    admit();
    return () => undefined;
  }
  const margin = `${String(DEFAULT_SCROLL_PRELOAD_MARGIN_PX)}px 0px`;
  const observer = new Observer(
    (entries) => {
      const current = entries[entries.length - 1];
      // Reading view initially stacks all entering previews at zero height.
      if (current?.target === button && current.intersectionRatio > 0) {
        observer.disconnect();
        admit();
      }
    },
    { rootMargin: margin, scrollMargin: margin, threshold: Number.EPSILON },
  );
  observer.observe(button);
  return () => observer.disconnect();
}

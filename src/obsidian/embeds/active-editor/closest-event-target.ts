/** Accept elements from the editor's iframe as well as the owning window. */
export function closestEventTarget(target: EventTarget | null, selector: string): Element | null {
  return hasClosest(target) ? target.closest(selector) : null;
}

function hasClosest(target: EventTarget | null): target is EventTarget & Pick<Element, "closest"> {
  return target !== null && "closest" in target && typeof target.closest === "function";
}

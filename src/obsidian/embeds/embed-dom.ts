const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** Namespace checks also work in detached documents and across window boundaries. */
export function isHtmlElement(element: Element | null | undefined): element is HTMLElement {
  return element?.namespaceURI === HTML_NAMESPACE;
}

export function isSvgRoot(element: Element): element is SVGSVGElement {
  return element.namespaceURI === SVG_NAMESPACE && element.localName === "svg";
}

export function isHtmlImage(element: Element): element is HTMLImageElement {
  return isHtmlElement(element) && element.localName === "img";
}

export function isElementNode(node: Node): node is Element {
  return node.nodeType === 1;
}

export function containsEventTarget(element: Element, target: EventTarget | null): boolean {
  const constructor = element.ownerDocument.defaultView?.Node;
  return constructor !== undefined && isDomNode(target, constructor) && element.contains(target);
}

function isDomNode(target: EventTarget | null, constructor: typeof Node): target is Node {
  if (target instanceof constructor) {
    return true;
  }
  if (target === null || !("nodeType" in target)) {
    return false;
  }
  // Node's native receiver check also accepts nodes adopted from another window.
  try {
    constructor.prototype.isSameNode.call(target, null);
    return true;
  } catch {
    return false;
  }
}

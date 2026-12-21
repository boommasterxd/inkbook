import { PRESENTATION_ATTRIBUTES, pathPresentation } from "../content/element-presentation";
import { positionedTransform, strokeShapeBounds } from "../content/stroke-position";
import type { Bounds } from "../../../domain/geometry/primitives";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { MutableSceneInstrumentation } from "../types";
import { SVG_NAMESPACE } from "../constants";
import type { SceneDom } from "../scene-dom";
import type { SvgPathPart } from "../../../domain/geometry/svg-path-part";
import { buildElementPathParts } from "../../../domain/geometry/element-path";
import { calculateElementBounds } from "../../../domain/geometry/bounds";
import { imageMotionSnapshot } from "../content/mounted-image";
import { normalizeStrokePaint } from "../../../domain/geometry/pressure/pressure-paint";
import { setTextMotionOrigin } from "../content/mounted-text";

export interface MotionVisual {
  readonly releases?: readonly (() => void)[];
  readonly bytes: number;
  readonly targets: readonly MotionVisualTarget[];
  readonly nodes: readonly SVGElement[];
}

interface MotionGeometryReader {
  readonly bounds?: (id: string) => Bounds | undefined;
  readonly image?: (
    element: InkElementV1,
    maximumBytes: number,
  ) =>
    | { readonly root: SVGGElement; readonly bytes: number; readonly release: () => void }
    | undefined;
  readonly path: (element: InkElementV1) => readonly SvgPathPart[] | undefined;
  readonly text: (
    element: InkElementV1,
    maximumNodes: number,
    maximumBytes: number,
  ) =>
    | { readonly root: SVGGElement; readonly nodes: readonly SVGElement[]; readonly bytes: number }
    | undefined;
}
type GeometryReader =
  ((element: InkElementV1) => readonly SvgPathPart[] | undefined) | MotionGeometryReader;

export function sceneMotionGeometryReader(
  dom: SceneDom,
  content: {
    readonly readCanonicalStrokePath: MotionGeometryReader["path"];
    readonly textMotionSnapshot: MotionGeometryReader["text"];
    readonly mountedBounds?: (id: string) => Bounds | undefined;
  },
  instrumentation: MutableSceneInstrumentation,
): MotionGeometryReader {
  return {
    bounds: (id) => content.mountedBounds?.(id),
    path: (element) => content.readCanonicalStrokePath(element),
    text: (element, nodes, bytes) => content.textMotionSnapshot(element, nodes, bytes),
    image: (element, bytes) => imageMotionSnapshot(dom, element, bytes, instrumentation),
  };
}

interface MotionVisualTarget {
  readonly node: SVGElement;
  opacity: number;
  renderedOpacity: number;
  readonly position?: string;
}

export function createMotionVisual(
  ownerDocument: Document,
  parent: SVGGElement | DocumentFragment,
  elements: readonly InkElementV1[],
  remainingPaths: number,
  remainingBytes: number,
  reader?: GeometryReader,
): MotionVisual {
  const nodes: SVGElement[] = [];
  const targets: MotionVisualTarget[] = [];
  const releases: (() => void)[] = [];
  let bytes = 0;
  for (const element of elements) {
    if (motionBudgetExhausted(nodes.length, bytes, remainingPaths, remainingBytes)) {
      return { bytes, nodes, targets, releases };
    }
    if (element.kind === "text" || element.kind === "image") {
      bytes += appendTextVisual(parent, element, {
        reader,
        remainingPaths: remainingPaths - nodes.length,
        remainingBytes: remainingBytes - bytes,
        nodes,
        targets,
        releases,
      });
      continue;
    }
    const readCanonicalPath = typeof reader === "function" ? reader : reader?.path;
    const canonical = readCanonicalPath?.(element);
    const motionBounds = motionGeometryBounds(reader, element, canonical !== undefined);
    const parts = canonical ?? buildElementPathParts(element);
    const grouped = element.kind === "stroke" && element.style.pressureEnabled;
    const groupBytes = parts.reduce((total, part) => total + part.d.length * 2, 0);
    if (nodes.length + parts.length > remainingPaths || bytes + groupBytes > remainingBytes) {
      return { bytes, nodes, targets, releases };
    }
    let group: SVGGElement | undefined;
    if (grouped) {
      group = ownerDocument.createElementNS(SVG_NAMESPACE, "g");
      group.setAttribute("pointer-events", "none");
      group.setAttribute("aria-hidden", "true");
      const { opacity } = normalizeStrokePaint(element.style);
      group.setAttribute("opacity", String(opacity));
      setPathMotionOrigin(group, motionBounds.bounds);
      parent.append(group);
      targets.push({ node: group, opacity, renderedOpacity: opacity });
    }
    appendMotionPaths(element, parts, {
      ownerDocument,
      parent: group ?? parent,
      localBounds: group === undefined ? motionBounds.localBounds : undefined,
      canonical: canonical !== undefined,
      nodes,
      targets,
    });
    bytes += groupBytes;
  }
  return { bytes, nodes, targets, releases };
}

function appendMotionPaths(
  element: InkElementV1,
  parts: readonly SvgPathPart[],
  context: {
    readonly ownerDocument: Document;
    readonly parent: SVGGElement | DocumentFragment;
    readonly localBounds: Bounds | undefined;
    readonly canonical: boolean;
    readonly nodes: SVGElement[];
    readonly targets: MotionVisualTarget[];
  },
): void {
  for (const part of parts) {
    const { ownerDocument, parent, localBounds, canonical, nodes, targets } = context;
    const node = appendMotionPath(ownerDocument, parent, element, part, canonical);
    if (localBounds !== undefined) {
      setPathMotionOrigin(node, localBounds);
      targets.push({
        node,
        opacity: 1,
        renderedOpacity: 1,
        position: canonical ? strokeCssPosition(element) : "",
      });
    }
    nodes.push(node);
  }
}

function motionGeometryBounds(
  reader: GeometryReader | undefined,
  element: InkElementV1,
  canonical: boolean,
): { readonly bounds: Bounds; readonly localBounds: Bounds } {
  const bounds =
    (typeof reader === "object" ? reader.bounds?.(element.id) : undefined) ??
    calculateElementBounds(element);
  return { bounds, localBounds: canonical ? strokeShapeBounds(element, bounds) : bounds };
}

function appendTextVisual(
  parent: SVGGElement | DocumentFragment,
  element: InkElementV1,
  context: {
    readonly reader: GeometryReader | undefined;
    readonly remainingPaths: number;
    readonly remainingBytes: number;
    readonly nodes: SVGElement[];
    readonly targets: MotionVisualTarget[];
    readonly releases: (() => void)[];
  },
): number {
  if (typeof context.reader !== "object") {
    return 0;
  }
  const snapshot =
    element.kind === "image"
      ? context.reader.image?.(element, context.remainingBytes)
      : context.reader.text(element, context.remainingPaths, context.remainingBytes);
  if (snapshot === undefined) {
    return 0;
  }
  parent.append(snapshot.root);
  snapshot.root.setAttribute("pointer-events", "none");
  snapshot.root.setAttribute("aria-hidden", "true");
  context.nodes.push(...("nodes" in snapshot ? snapshot.nodes : [snapshot.root]));
  if ("release" in snapshot) {
    context.releases.push(snapshot.release);
  }
  const position =
    element.kind === "text" || element.kind === "image"
      ? setTextMotionOrigin(snapshot.root, element)
      : "";
  context.targets.push({ node: snapshot.root, opacity: 1, renderedOpacity: 1, position });
  return snapshot.bytes;
}

function appendMotionPath(
  ownerDocument: Document,
  parent: SVGGElement | DocumentFragment,
  element: InkElementV1,
  part: ReturnType<typeof buildElementPathParts>[number],
  canonical: boolean,
): SVGPathElement {
  const node = ownerDocument.createElementNS(SVG_NAMESPACE, "path");
  node.setAttribute("d", part.d);
  const transform = canonical ? positionedTransform(element, null) : null;
  if (transform !== null) {
    node.setAttribute("transform", transform);
  }
  node.setAttribute("pointer-events", "none");
  node.setAttribute("aria-hidden", "true");
  const presentation = pathPresentation(element, part, "overlay");
  for (const attribute of PRESENTATION_ATTRIBUTES) {
    const value = presentation[attribute];
    if (value !== null) {
      node.setAttribute(attribute, value);
    }
  }
  parent.append(node);
  return node;
}

function motionBudgetExhausted(
  paths: number,
  bytes: number,
  remainingPaths: number,
  remainingBytes: number,
): boolean {
  return paths >= remainingPaths || bytes >= remainingBytes;
}

function strokeCssPosition(element: InkElementV1): string {
  const offset = element.kind === "stroke" ? element.offset : undefined;
  return offset === undefined ? "" : `translate(${offset.x}px, ${offset.y}px) `;
}

export function removeMotionVisual(visual: MotionVisual): void {
  for (const target of visual.targets) {
    target.node.remove();
  }
  for (const release of visual.releases ?? []) {
    release();
  }
}

export function writeMotionVisual(visual: MotionVisual, opacity: number, scale: number): void {
  for (const target of visual.targets) {
    target.renderedOpacity = Number(format(opacity * target.opacity));
    writeMotionStyle(target.node, target.renderedOpacity, scale, target.position);
  }
}

export function writeMotionStyle(
  node: SVGElement,
  opacity: number,
  scale: number,
  position = "",
): void {
  node.style.setProperty("opacity", format(opacity));
  node.style.setProperty("transform", `${position}scale(${format(scale)})`);
  node.setAttribute(
    "data-inkbook-motion",
    node.style.getPropertyValue("transform-origin") ? "page" : "",
  );
}

export function clearMotionStyle(node: SVGElement): void {
  node.style.removeProperty("opacity");
  node.style.removeProperty("transform");
  node.style.removeProperty("transform-origin");
  node.removeAttribute("data-inkbook-motion");
}

export function setPathMotionOrigin(node: SVGElement, bounds: Bounds): void {
  node.style.setProperty(
    "transform-origin",
    `${(bounds.minX + bounds.maxX) / 2}px ${(bounds.minY + bounds.maxY) / 2}px`,
  );
}

function format(value: number): string {
  return String(Math.round(value * 10_000) / 10_000);
}

import type { InkElementV1, StrokeElementV1 } from "../../../domain/schema/public";
import { type SvgPathPart, buildLinearPathParts } from "../../../domain/geometry/element-path";
import type { MountedSceneElement } from "../content/mounted-element";
import type { MutableSceneInstrumentation } from "../types";
import { SVG_NAMESPACE } from "../constants";
import { SelectionCenterCache } from "./selection-center-cache";
import { positionedTransform } from "../content/stroke-position";
import { sameStrokeLocalPivot } from "../../../domain/geometry/stroke-position";

/** One screen-sized indicator follows displayed center geometry, independently of ink paint. */
export class SelectionCenterTrace {
  public readonly node: SVGPathElement;
  readonly #attributes = new Map<SVGElement, Map<string, string>>();
  readonly #instrumentation: MutableSceneInstrumentation;
  readonly #cache: SelectionCenterCache;
  #basis: InkElementV1 | undefined;
  #parts: readonly SvgPathPart[] | undefined;
  #bytes = 256;

  public constructor(
    parent: SVGGElement,
    entry: MountedSceneElement,
    instrumentation: MutableSceneInstrumentation,
    cache: SelectionCenterCache,
  ) {
    this.#cache = cache;
    this.#instrumentation = instrumentation;
    this.node = parent.ownerDocument.createElementNS(SVG_NAMESPACE, "path");
    this.#attributes.set(this.node, new Map());
    this.write(this.node, "data-selection-element-id", entry.id);
    for (const [name, value] of Object.entries({
      class: "inkbook-selection-center-trace",
      fill: "none",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "vector-effect": "non-scaling-stroke",
    })) {
      this.write(this.node, name, value);
    }
    instrumentation.selectionTraceNodesCreated += 1;
  }

  public memoryUsage(): number {
    return this.#bytes;
  }

  public get elementKind(): InkElementV1["kind"] | undefined {
    return this.#basis?.kind;
  }

  public update(
    entry: MountedSceneElement,
    element: InkElementV1,
    parts: readonly SvgPathPart[],
    cachedCenterPath?: string | null,
  ): void {
    if (this.needsGeometry(element, parts)) {
      let path: string;
      if (element.kind === "stroke" && element.style.pressureEnabled) {
        // Null is an observed miss; undefined leaves lookup to this update.
        const cached =
          cachedCenterPath === null ? undefined : (cachedCenterPath ?? this.#cache.read(element));
        path = cached ?? this.#cache.build(element);
        if (cached === undefined) {
          this.#instrumentation.selectionTraceGeometryBuilds += 1;
        }
      } else if (element.kind === "text" || element.kind === "image") {
        const { x, y, width, height } = element;
        path = `M ${x} ${y} H ${x + width} V ${y + height} H ${x} Z`;
      } else {
        const geometry =
          element.kind === "arrow" ? buildLinearPathParts(element, "centerline") : parts;
        if (element.kind === "arrow") {
          this.#instrumentation.selectionTraceGeometryBuilds += 1;
        }
        path = geometry.map(({ d }) => d).join("");
      }
      this.write(this.node, "d", path);
    }
    this.#basis = element;
    this.#parts = parts;
    this.transform(entry.appliedPreviewTransform);
  }

  public transform(transform: string | null): void {
    this.write(this.node, "transform", positionedTransform(this.#basis, transform));
  }

  public release(): void {
    this.node.remove();
    this.#instrumentation.selectionTraceNodesRemoved += 1;
    this.#attributes.clear();
    this.#basis = undefined;
    this.#parts = undefined;
    this.#bytes = 0;
  }

  public needsGeometry(element: InkElementV1, parts: readonly SvgPathPart[]): boolean {
    const previous = this.#basis;
    if (previous === element && this.#parts === parts) {
      return false;
    }
    if (previous === undefined || previous.kind !== element.kind) {
      return true;
    }
    if (element.kind === "text" || element.kind === "image") {
      return previous !== element;
    }
    if (element.kind === "stroke" && element.style.pressureEnabled) {
      return previous.kind !== "stroke" || !sameStrokeCenters(previous, element);
    }
    return this.#parts !== parts;
  }

  private write(node: SVGElement, name: string, value: string | null): void {
    const attributes = this.#attributes.get(node)!;
    const previous = attributes.get(name) ?? null;
    if (previous === value) {
      return;
    }
    if (value === null) {
      node.removeAttribute(name);
      attributes.delete(name);
    } else {
      node.setAttribute(name, value);
      attributes.set(name, value);
    }
    this.#bytes += ((value?.length ?? 0) - (previous?.length ?? 0)) * 2;
    this.#instrumentation.attributeWrites += 1;
    this.#instrumentation.selectionTraceAttributeWrites += 1;
  }
}

function sameStrokeCenters(a: StrokeElementV1, b: StrokeElementV1): boolean {
  return (
    a.style.pressureEnabled === b.style.pressureEnabled &&
    a.points === b.points &&
    a.rotation === b.rotation &&
    sameStrokeLocalPivot(a, b) &&
    a.style.width === b.style.width
  );
}

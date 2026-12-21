import {
  type ConnectedSelectionPreview,
  type OrientedSelectionFrame,
  type SelectedElementGeometry,
  type SelectionHandlePreview,
  type SelectionOutline,
  type SelectionOverlayGeometry,
  type SelectionPreviewTransform,
  createSelectionFrameAtRotation,
  selectionOverlayGeometry,
} from "../../../../editor/selection/public";
import type { InkElementV1, PointV1, TextElementV2 } from "../../../../domain/schema/public";
import { calculateElementBounds, normalizeRotation } from "../../../../domain/geometry/public";
import { selectionOverlayFill, selectionOverlayPaths } from "./selection-overlay-path";
import type { PreviewBoundsTransform } from "../../../../rendering/scene/types";
import type { ProgressivePreviewPurpose } from "../../../../rendering/scene/presentation/connected-preview-cohort";
import type { ProgressivePreviewTransform } from "../../../../rendering/scene/presentation/progressive-element-preview";

import { selectionPreviewBounds } from "./selection-preview-bounds";
import { selectionPreviewMatrix } from "../../../../editor/selection/transform/selection-preview-matrix";
import { selectionSnapGuidePath } from "./snap-marker-path";

export interface HandleInteractionRenderer {
  setSelectedElements?(ids: ReadonlySet<string>): void;
  beginPreviewCommit?(): {
    arm(ids: readonly string[]): boolean;
    cancel(): void;
  };
  clearElementPreviews(): void;
  clearPreviewTransforms(): void;
  clearProgressiveElementPreviews?(): void;
  flushPointerFeedbackFrame(): void;
  setElementPreviews(elements: readonly InkElementV1[], version: number): void;
  setProgressiveElementPreviews?(
    ids: readonly string[],
    materialize: (id: string) => InkElementV1 | undefined,
    version: number,
    feedback?: ProgressivePreviewTransform,
    purpose?: ProgressivePreviewPurpose,
  ): void;
  setSelectionOverlayPath(
    d: string | null,
    fill?: "accent" | "none",
    handles?: string | null,
    retainedTextFeedback?: boolean,
  ): void;
  setLockedSelectionOverlayPath?(d: string | null): void;
  setSnapMarkerPath(d: string | null): void;
  setPreviewTransform(
    ids: readonly string[],
    transform: string | null,
    version: number,
    strokeWidth?: "preserve" | "scale",
    transformBounds?: PreviewBoundsTransform,
    matrix?: ProgressivePreviewTransform["matrix"] | ProgressivePreviewTransform,
  ): void;
  suppressMotionForNextDelta(ids: readonly string[]): void;
}

interface HandlePreviewContext {
  readonly frame: OrientedSelectionFrame | null;
  readonly selected: readonly SelectedElementGeometry[];
  readonly selectedIds: ReadonlySet<string>;
}

export class SelectionHandlePresentation {
  public keyboardFocus: number | null = null;
  readonly #pageToScreen: (point: PointV1) => PointV1;
  readonly #renderer: HandleInteractionRenderer;
  readonly #zoom: () => number;
  #version = 0;

  public constructor(
    renderer: HandleInteractionRenderer,
    pageToScreen: (point: PointV1) => PointV1,
    zoom: () => number,
    private readonly editingFrame?: (
      selected: readonly SelectedElementGeometry[],
    ) => OrientedSelectionFrame | null,
  ) {
    this.#renderer = renderer;
    this.#pageToScreen = pageToScreen;
    this.#zoom = zoom;
  }

  public clearPreviews(): void {
    this.#renderer.clearPreviewTransforms();
    this.#renderer.clearElementPreviews();
  }

  public dispose(): void {
    this.clearPreviews();
    this.#renderer.setSelectionOverlayPath(null);
    this.#renderer.setLockedSelectionOverlayPath?.(null);
    this.#renderer.setSnapMarkerPath(null);
  }

  public renderGeometry(
    selected: readonly SelectedElementGeometry[],
    geometry: SelectionOverlayGeometry | null,
    snap: SelectionHandlePreview["snapGuide"] = null,
    retainedTextFeedback = false,
  ): SelectionOutline | null {
    const paths = selectionOverlayPaths(
      selected,
      {
        pageToScreen: this.#pageToScreen,
        zoom: this.#zoom(),
        focusedHandleIndex: this.keyboardFocus,
      },
      geometry,
    );
    const args = [paths.outline, selectionOverlayFill(selected), paths.handles] as const;
    if (retainedTextFeedback) {
      this.#renderer.setSelectionOverlayPath(...args, true);
    } else {
      this.#renderer.setSelectionOverlayPath(...args);
    }
    this.#renderer.setSnapMarkerPath(
      snap === null ? null : selectionSnapGuidePath(snap, this.#pageToScreen),
    );
    return geometry?.outline ?? null;
  }

  public renderPreview(
    context: HandlePreviewContext,
    preview: SelectionHandlePreview,
    connected: ConnectedSelectionPreview,
    scaleElements: readonly InkElementV1[],
  ): number | undefined {
    const exactGeometry = preview.exactElements.map((element) => ({
      bounds: calculateElementBounds(element),
      element,
    }));
    const exact = exactGeometry.filter(({ element }) => context.selectedIds.has(element.id));
    const exactOverlay =
      preview.transform === null ||
      preview.transform?.kind === "scale" ||
      connected.selectedPreviewIds.size > 0
        ? exact
        : [];
    let exactFrame;
    if (preview.transform?.kind === "scale" && preview.previewFrame !== null) {
      exactFrame = preview.previewFrame;
    } else {
      if (exactOverlay.length > 1) {
        exactFrame = createSelectionFrameAtRotation(
          exactOverlay.map(({ element }) => element),
          previewFrameRotation(context.frame, preview.transform),
        );
      } else {
        exactFrame = null;
      }
    }
    let basePreviewElements;
    if (preview.transform === null || preview.textScaleBasis !== undefined) {
      basePreviewElements = uniquePreviewElements(preview.exactElements, connected.elements);
    } else {
      if (preview.exactPreviewTruncated) {
        basePreviewElements = connected.elements;
      } else {
        basePreviewElements = preview.exactElements.filter(
          ({ id }) => !context.selectedIds.has(id) || connected.selectedPreviewIds.has(id),
        );
      }
    }
    this.#version += 1;
    this.#renderer.setElementPreviews(
      uniquePreviewElements(basePreviewElements, scaleElements),
      this.#version,
    );
    this.#renderConnectedPreview(connected, preview.transform);
    const previewFrame = exactOverlay.length === 0 ? preview.previewFrame : null;
    const selected = exactOverlay.length === 0 ? context.selected : exactOverlay;
    const editingFrame = this.editingFrame?.(selected);
    const geometry = selectionOverlayGeometry(
      selected,
      this.#zoom(),
      previewOverlayTransform(preview, exactOverlay.length, editingFrame),
      editingFrame ?? (exactOverlay.length === 0 ? (previewFrame ?? context.frame) : exactFrame),
    );
    const outline = this.renderGeometry(
      selected,
      geometry,
      preview.snapGuide,
      preview.textScaleBasis !== undefined,
    );
    return previewMaximumBottom(exactGeometry, connected.elements, outline);
  }

  #renderConnectedPreview(
    connected: ConnectedSelectionPreview,
    transform: SelectionPreviewTransform | null,
  ): void {
    if (connected.progressive !== undefined && transform?.kind !== "scale") {
      this.#renderer.setProgressiveElementPreviews?.(
        connected.progressive.ids,
        connected.progressive.materialize,
        this.#version,
        undefined,
        "connected",
      );
    }
  }

  public renderProgressive(
    ids: readonly string[],
    materialize: (id: string) => InkElementV1 | undefined,
    transform: Extract<SelectionPreviewTransform, { kind: "scale" }>,
    connected?: ProgressivePreviewPurpose,
    selection?: ReadonlySet<string>,
  ): void {
    this.#version += 1;
    const inverse = transformString({
      ...transform,
      delta: { x: 0, y: 0 },
      factors: { x: 1 / transform.factors.x, y: 1 / transform.factors.y },
    });
    this.#renderer.setProgressiveElementPreviews?.(
      ids,
      materialize,
      this.#version,
      {
        ...(connected === undefined && selection !== undefined
          ? { selection, selectionSize: ids.length }
          : {}),
        invertible:
          Number.isFinite(1 / transform.factors.x) && Number.isFinite(1 / transform.factors.y),
        matrix: selectionPreviewMatrix(transform)!,
        transformBounds: selectionPreviewBounds(transform),
        transform: transformString(transform)!,
        inverse: `${inverse} translate(${String(-transform.delta.x)} ${String(-transform.delta.y)})`,
      },
      connected,
    );
  }

  public renderTransform(
    ids: readonly string[],
    transform: SelectionPreviewTransform | null,
    textBasis?: TextElementV2,
    selection?: ReadonlySet<string>,
  ): void {
    this.#version += 1;
    const transformBounds = transform === null ? undefined : selectionPreviewBounds(transform);
    const matrix = selectionPreviewMatrix(transform);
    const value = transformString(transform);
    if (transform?.kind === "rotate" && selection?.size === ids.length && textBasis === undefined) {
      this.#renderer.setPreviewTransform(ids, value, this.#version, "scale", transformBounds, {
        matrix: matrix!,
        selection,
        selectionSize: ids.length,
        invertible: true,
        transformBounds: selectionPreviewBounds(transform),
        transform: value!,
        inverse: transformString({ ...transform, degrees: -transform.degrees })!,
      });
      return;
    }
    this.#renderer.setPreviewTransform(
      ids,
      value,
      this.#version,
      transform?.kind === "scale" ? "preserve" : "scale",
      textBasis === undefined || transformBounds === undefined
        ? transformBounds
        : (_bounds, padding) => transformBounds(calculateElementBounds(textBasis), padding),
      textBasis === undefined
        ? matrix
        : {
            matrix: matrix!,
            textBasis,
            transform: value!,
            inverse:
              transform?.kind === "scale"
                ? transformString({
                    ...transform,
                    factors: { x: 1 / transform.factors.x, y: 1 / transform.factors.y },
                  })!
                : "",
          },
    );
  }
}

export function strokeOutlineFrame(
  selected: readonly SelectedElementGeometry[],
  outline: SelectionOverlayGeometry["outline"] | undefined,
): OrientedSelectionFrame | null {
  const element = selected.length === 1 ? selected[0]?.element : undefined;
  if (element?.kind !== "stroke" || outline?.kind !== "polygon" || outline.points.length !== 4) {
    return null;
  }
  const [first, second, third, fourth] = outline.points;
  return { points: [first!, second!, third!, fourth!], rotation: element.rotation };
}

function previewOverlayTransform(
  preview: SelectionHandlePreview,
  exactCount: number,
  editingFrame: OrientedSelectionFrame | null | undefined,
): SelectionPreviewTransform | null {
  return preview.textScaleBasis !== undefined ||
    (exactCount === 0 && (editingFrame || preview.previewFrame === null))
    ? preview.transform
    : null;
}

function previewFrameRotation(
  frame: OrientedSelectionFrame | null,
  transform: SelectionPreviewTransform | null,
): number {
  const delta = transform?.kind === "rotate" ? transform.degrees : 0;
  return normalizeRotation((frame?.rotation ?? 0) + delta);
}

function previewMaximumBottom(
  exact: readonly SelectedElementGeometry[],
  connected: readonly InkElementV1[],
  outline: SelectionOutline | null,
): number | undefined {
  let maximum = Number.NEGATIVE_INFINITY;
  for (const { bounds } of exact) {
    maximum = Math.max(maximum, bounds.maxY);
  }
  for (const element of connected) {
    maximum = Math.max(maximum, calculateElementBounds(element).maxY);
  }
  if (outline?.kind === "linear") {
    maximum = Math.max(maximum, outline.start.y, outline.end.y, outline.bend?.y ?? maximum);
  } else if (outline !== null) {
    for (const point of outline.points) {
      maximum = Math.max(maximum, point.y);
    }
  }
  return Number.isFinite(maximum) ? maximum : undefined;
}

function uniquePreviewElements(
  base: readonly InkElementV1[],
  scale: readonly InkElementV1[],
): readonly InkElementV1[] {
  if (scale.length === 0) {
    return base;
  }
  if (base.length === 0) {
    return scale;
  }
  const scaleIds = new Set(scale.map(({ id }) => id));
  return [...base.filter(({ id }) => !scaleIds.has(id)), ...scale];
}

function transformString(transform: SelectionPreviewTransform | null): string | null {
  if (transform === null) {
    return null;
  }
  if (transform.kind === "translate") {
    return `translate(${String(transform.delta.x)} ${String(transform.delta.y)})`;
  }
  if (transform.kind === "rotate") {
    return `rotate(${String(transform.degrees)} ${String(transform.center.x)} ${String(transform.center.y)})`;
  }
  return `translate(${String(transform.delta.x)} ${String(transform.delta.y)}) translate(${String(transform.anchor.x)} ${String(transform.anchor.y)}) rotate(${String(transform.rotation)}) scale(${String(transform.factors.x)} ${String(transform.factors.y)}) rotate(${String(-transform.rotation)}) translate(${String(-transform.anchor.x)} ${String(-transform.anchor.y)})`;
}

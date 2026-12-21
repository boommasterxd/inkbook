import { type ActiveHandleGesture, commitHandlePreview } from "./handle-preview-commit";
import {
  ConnectedSelectionPreviewSession,
  HitTestScratch,
  type OrientedSelectionFrame,
  type SelectedElementGeometry,
  SelectionFrameSession,
  type SelectionHandle,
  type SelectionHandlePreview,
  SelectionHandleSession,
  type SelectionOverlayGeometry,
  selectionOverlayGeometry,
} from "../../../../editor/selection/public";
import type { InkElementV1, TextElementV2 } from "../../../../domain/schema/public";
import { SelectionHandlePresentation, strokeOutlineFrame } from "./handle-presentation";
import {
  preferredSelectionHandle,
  selectionCursorAt,
  selectionCursorHandle,
  selectionHandleCursor,
} from "./selection-cursor";
import type { ActiveEditorHandleInteractionOptions } from "./handle-interaction-contracts";
import { ConnectionPreviewPreparation } from "./connection-preview-preparation";
import type { PointerSample } from "../../../../editor/input/index";
import { SelectionGeometryCache } from "./selection-geometry-cache";
import { SelectionPointerFrame } from "./selection-pointer-frame";
import { SelectionScalePreviewPlan } from "./selection-scale-preview";
import { TextEditingFrame } from "./text-editing-frame";
import type { ToolSystemCursor } from "../../../../editor/input/tool-cursor";
import { activeSnapFeatures } from "./snapping-settings";
import { connectedHandlePreview } from "./connected-handle-preview";
import { lockedSelectionOutline } from "./locked-selection-outline";
import { selectionHandleAction } from "./selection-handle-action";
import { subscribeSelectionHandleRefresh } from "./selection-handle-refresh";
export type { ActiveEditorHandleInteractionOptions } from "./handle-interaction-contracts";
interface PendingHandleSample {
  readonly pointer: PointerSample;
  readonly snappingInverted: boolean;
  readonly uniformScale: boolean;
}
export class ActiveEditorHandleInteraction {
  readonly #editingFrame = new TextEditingFrame();
  readonly #pointerFrame: SelectionPointerFrame;
  readonly #presentation: SelectionHandlePresentation;
  readonly #selectionFrames: SelectionFrameSession;
  #connectionPreparation: ConnectionPreviewPreparation | undefined;
  #lastSample: PendingHandleSample | undefined;
  readonly #unsubscribeStore: () => void;
  readonly #geometry = new SelectionGeometryCache();
  #renderedSelection: ReadonlySet<string> | undefined;
  #renderedRevision = -1;
  #renderedSelectionSize = -1;
  #renderedGeometry: readonly SelectedElementGeometry[] = [];
  #renderedFrame: OrientedSelectionFrame | null = null;
  #renderedZoom = 1;
  #publishedSelection: ReadonlySet<string> | undefined;
  #cursorGeometry: SelectionOverlayGeometry | null = null;
  #cursorRotation = 0;
  #cursorLinear: InkElementV1 | undefined;
  readonly #cursorLinearHit = new HitTestScratch();
  #active: ActiveHandleGesture | undefined;
  #pendingSample: PendingHandleSample | undefined;
  #previewMaximumBottom: number | undefined;
  #disposed = false;
  public constructor(private readonly options: ActiveEditorHandleInteractionOptions) {
    this.#pointerFrame = new SelectionPointerFrame(options.frameScheduler);
    this.#presentation = new SelectionHandlePresentation(
      options.renderer,
      options.pageToScreen,
      options.zoom,
      (selected) => this.#editingFrame.preview(selected),
    );
    this.#selectionFrames = options.selectionFrames ?? new SelectionFrameSession();
    this.#unsubscribeStore = subscribeSelectionHandleRefresh(
      options,
      () => {
        this.#geometry.invalidate();
        this.#renderedRevision = -1;
        return this.#active === undefined;
      },
      () => this.renderCameraSelection(),
    );
  }
  public get activePointerId(): number | undefined {
    return this.#active?.pointerId;
  }
  public setTextEditingHeight(id: string, height: number | undefined, basis?: TextElementV2): void {
    if (this.#disposed || !this.#editingFrame.set(id, height, basis)) {
      return;
    }
    if (this.#active) {
      this.#renderActivePreview(this.#active, this.#active.session.preview);
    } else {
      this.renderSelection();
    }
  }
  public setKeyboardFocus(index: number | null): void {
    if (this.#presentation.keyboardFocus === index) {
      return;
    }
    this.#presentation.keyboardFocus = index;
    this.renderSelection();
  }
  public get activePointerType(): PointerSample["pointerType"] | undefined {
    return this.#active?.pointerType;
  }
  public cursorAt(pointer: PointerSample, visualOnly?: boolean): ToolSystemCursor | undefined {
    if (this.#active !== undefined) {
      return this.#active.cursor;
    }
    return selectionCursorAt(this.#cursorGeometry, pointer, {
      zoom: this.options.zoom(),
      rotation: this.#cursorRotation,
      linear: this.#cursorLinear,
      hit: this.#cursorLinearHit,
      selected: this.#geometry.editable,
      ...(visualOnly === undefined ? {} : { handlesOnly: true, visualOnly }),
    });
  }
  public cancel(pointerId?: number): boolean {
    const active = this.#active;
    if (!active || (pointerId !== undefined && active.pointerId !== pointerId)) {
      return false;
    }
    this.#discardPendingSample();
    active.session.cancel();
    this.options.layout?.finish(false);
    this.#finish();
    return true;
  }
  public dispose(): void {
    this.#disposed = true;
    this.cancel();
    this.#unsubscribeStore();
    this.#geometry.release();
    this.#presentation.dispose();
    this.#cursorGeometry = null;
    this.#cursorLinear = undefined;
    this.#renderedSelection = undefined;
    this.#renderedGeometry = [];
    this.#renderedFrame = null;
  }
  public pointerDown(
    pointer: PointerSample,
    uniformScale = false,
    snappingInverted = false,
    preferredHandle?: SelectionHandle,
  ): boolean {
    if (this.#active !== undefined) {
      return false;
    }
    const { layout, model, reflowText, sceneStore, workScheduler, zoom } = this.options;
    const selected = this.selectionGeometry();
    const frame = this.#editingFrame.resolve(selected, this.#selectionFrames);
    this.#cacheCursorGeometry(selected, frame);
    const handles = this.#cursorGeometry?.handles ?? [];
    const handle = preferredHandle
      ? preferredSelectionHandle(handles, preferredHandle)
      : selectionCursorHandle(this.#cursorGeometry, pointer, zoom(), selected);
    if (handle === null) {
      return false;
    }
    const elements = selected.map(({ element }) => element);
    const ids = elements.map(({ id }) => id);
    const selectedIds = new Set(ids);
    const action = selectionHandleAction(handle, selected, frame);
    const configuredSnapping = this.options.snapping?.();
    const snapping =
      configuredSnapping === undefined ? undefined : structuredClone(configuredSnapping);
    const connectedPreview = new ConnectedSelectionPreviewSession(
      model.store,
      action.kind === "table-header" || action.kind === "table-column" ? [] : elements,
      selectedIds,
    );
    const scalePreview = new SelectionScalePreviewPlan(selected);
    const connectedTransformIds = ids.filter((id) => !connectedPreview.selectedPreviewIds.has(id));
    this.#active = {
      selectionSource: this.#geometry.editableIds,
      cursor:
        handle.kind === "rotate" ? "grabbing" : selectionHandleCursor(handle, this.#cursorRotation),
      connectedPreview,
      connectedTransformIds,
      frame,
      grabOffset: {
        x: pointer.x - handle.point.x,
        y: pointer.y - handle.point.y,
      },
      pointerId: pointer.pointerId,
      pointerType: pointer.pointerType,
      selected,
      selectedIds,
      scalePreview,
      snapping,
      session: new SelectionHandleSession({
        onPreviewReady: (preview) => {
          const active = this.#active;
          if (active?.session.preview === preview) {
            this.#renderActivePreview(active, preview);
          }
        },
        action,
        elements,
        planner: model.store,
        requiresConnectionPreparation: () => connectedPreview.requiresPreparation,
        preparedFrame: frame,
        snap: {
          ...(workScheduler === undefined ? {} : { scheduler: workScheduler }),
          canConnect: (sourceId, targetId) => sceneStore.canConnect(sourceId, targetId),
          features: activeSnapFeatures(snapping, snappingInverted),
          pointerType: pointer.pointerType,
          spatial: sceneStore,
          targets: {
            get: (id, bounds) => sceneStore.getSnapTarget(id, bounds),
          },
          zoom: zoom(),
        },
        startPointer: handle.point,
        uniformScale,
        ...(reflowText === undefined ? {} : { reflowText }),
      }),
    };
    model.setGestureActive(true);
    this.#previewMaximumBottom = undefined;
    layout?.begin();
    const refreshConnections = () => {
      const sample = this.#lastSample;
      if (sample !== undefined && this.#active?.connectedPreview === connectedPreview) {
        this.pointerMove(sample.pointer, sample.uniformScale, sample.snappingInverted);
      }
    };
    this.#connectionPreparation = new ConnectionPreviewPreparation(
      {
        store: model.store,
        sceneStore: sceneStore,
        ...(workScheduler === undefined ? {} : { scheduler: workScheduler }),
      },
      elements.length === 1 ? elements[0] : undefined,
      refreshConnections,
    );
    this.#connectionPreparation.prepareConnected(connectedPreview, refreshConnections);
    return true;
  }
  public hitHandle(pointer: PointerSample, visualOnly = false): SelectionHandle | null {
    const selected = this.selectionGeometry();
    const frame = this.#editingFrame.resolve(selected, this.#selectionFrames);
    this.#cacheCursorGeometry(selected, frame);
    return selectionCursorHandle(
      this.#cursorGeometry,
      pointer,
      this.options.zoom(),
      selected,
      visualOnly,
    );
  }
  public pointerMove(
    pointer: PointerSample,
    uniformScale = false,
    snappingInverted = false,
  ): boolean {
    const active = this.#active;
    if (active === undefined || active.pointerId !== pointer.pointerId) {
      return false;
    }
    this.#pendingSample = { pointer, snappingInverted, uniformScale };
    this.#lastSample = this.#pendingSample;
    this.#connectionPreparation?.ensure();
    this.#pointerFrame.request(this.#applyIfActive, active);
    return true;
  }
  #applyPendingSample(active: ActiveHandleGesture): void {
    const sample = this.#pendingSample;
    if (sample === undefined || this.#active !== active) {
      return;
    }
    this.#pendingSample = undefined;
    const { pointer, snappingInverted, uniformScale } = sample;
    const preview = active.session.update(
      {
        x: pointer.x - active.grabOffset.x,
        y: pointer.y - active.grabOffset.y,
      },
      {
        snapFeatures: activeSnapFeatures(active.snapping, snappingInverted),
        uniformScale,
      },
    );
    this.#renderActivePreview(active, preview);
  }
  #renderActivePreview(active: ActiveHandleGesture, preview: SelectionHandlePreview): void {
    const retainedTextIds = active.scalePreview.retainedTextIds(preview);
    const materializeScale = active.session.createScalePreviewMaterializer();
    const scaleMaterializer =
      materializeScale === undefined
        ? undefined
        : active.scalePreview.materializer(materializeScale);
    const connected = connectedHandlePreview(active, preview, scaleMaterializer);
    if (connected === null) {
      this.#presentation.clearPreviews();
      return;
    }
    const scale = active.scalePreview.resolve(preview);
    if (preview.transform?.kind !== "scale" && connected.progressive === undefined) {
      this.options.renderer.clearProgressiveElementPreviews?.();
    }
    this.#presentation.renderTransform(
      active.scalePreview.transformIds(preview, active.connectedTransformIds),
      preview.transform,
      preview.textScaleBasis,
      connected.progressive === undefined &&
        connected.elements.length === 0 &&
        connected.selectedPreviewIds.size === 0
        ? active.selectionSource
        : undefined,
    );
    this.#updatePreviewBottom(
      this.#presentation.renderPreview(active, preview, connected, scale.elements),
    );
    if (preview.transform?.kind === "scale" && scaleMaterializer !== undefined) {
      this.#presentation.renderProgressive(
        active.connectedTransformIds,
        scaleMaterializer,
        preview.transform,
        connected.progressive ?? (retainedTextIds ? "connected" : undefined),
        connected.elements.length === 0 && connected.selectedPreviewIds.size === 0
          ? active.selectionSource
          : undefined,
      );
    }
    this.options.renderer.flushPointerFeedbackFrame();
  }
  public pointerUp(pointerId: number): boolean {
    const active = this.#active;
    if (active === undefined || active.pointerId !== pointerId) {
      return false;
    }
    let prepared = false;
    let releaseConnectedPreview: (() => void) | undefined;
    let layoutFinished = false;
    const finishLayout = (committed: boolean, maximumBottom?: number) => {
      if (layoutFinished) {
        return;
      }
      layoutFinished = true;
      this.options.layout?.finish(committed, maximumBottom);
    };
    try {
      this.#pointerFrame.cancel();
      this.#applyPendingSample(active);
      releaseConnectedPreview = this.#connectionPreparation?.retainPreview();
      this.#connectionPreparation = undefined;
      prepared = commitHandlePreview(
        {
          active,
          history: this.options.history,
          layout: { finish: finishLayout },
          preparedHistory: this.options.preparedHistory,
          renderer: this.options.renderer,
          selectionFrames: this.#selectionFrames,
          previewMaximumBottom: this.#previewMaximumBottom,
        },
        () => {
          try {
            releaseConnectedPreview?.();
          } finally {
            if (!this.#disposed) {
              this.renderCameraSelection();
            }
            this.options.onGestureSettled?.();
          }
        },
      );
      return true;
    } catch (error: unknown) {
      finishLayout(false);
      throw error;
    } finally {
      if (!prepared) {
        releaseConnectedPreview?.();
      }
      this.#finish(prepared);
    }
  }
  public renderSelection(): void {
    if (this.#active !== undefined) {
      return;
    }
    const selected = this.selectionGeometry();
    const ids = this.#geometry.editableIds;
    if (ids !== this.#publishedSelection && (ids.size > 0 || this.#publishedSelection?.size)) {
      this.options.renderer.setSelectedElements?.(ids);
      this.#publishedSelection = ids;
    }
    const frame = this.#editingFrame.resolve(selected, this.#selectionFrames);
    this.#cacheCursorGeometry(selected, frame);
    this.#renderedSelection = this.options.selection();
    this.#renderedSelectionSize = this.#renderedSelection.size;
    this.#renderedRevision = this.options.model.revision;
    this.#renderedGeometry = selected;
    this.#renderedZoom = this.options.zoom();
    this.#renderedFrame = frame ?? strokeOutlineFrame(selected, this.#cursorGeometry?.outline);
    this.#presentation.renderGeometry(selected, this.#cursorGeometry);
    this.#renderLockedSelection();
  }
  public renderCameraSelection(): void {
    if (this.#active !== undefined) {
      return;
    }
    if (
      this.#renderedRevision !== this.options.model.revision ||
      this.#renderedSelectionSize !== this.options.selection().size ||
      this.#renderedSelection !== this.options.selection()
    ) {
      this.renderSelection();
      return;
    }
    if (this.#renderedZoom !== this.options.zoom()) {
      this.#cacheCursorGeometry(this.#renderedGeometry, this.#renderedFrame);
      this.#renderedZoom = this.options.zoom();
    }
    this.#presentation.renderGeometry(this.#renderedGeometry, this.#cursorGeometry);
    this.#renderLockedSelection();
  }
  #cacheCursorGeometry(
    selected: readonly SelectedElementGeometry[],
    frame: OrientedSelectionFrame | null,
  ): void {
    this.#cursorGeometry = selectionOverlayGeometry(selected, this.options.zoom(), null, frame);
    this.#cursorLinear =
      this.#cursorGeometry?.outline.kind === "linear" ? selected[0]?.element : undefined;
    this.#cursorRotation =
      selected.length === 1 && selected[0]!.element.kind !== "stroke"
        ? selected[0]!.element.rotation
        : (frame?.rotation ?? 0);
  }
  #finish(retainOverlay = false): void {
    this.#connectionPreparation?.dispose();
    this.#connectionPreparation = undefined;
    this.#lastSample = undefined;
    this.#discardPendingSample();
    this.#active = undefined;
    this.#previewMaximumBottom = undefined;
    this.options.model.setGestureActive(false);
    this.#presentation.clearPreviews();
    if (!retainOverlay) {
      this.renderCameraSelection();
      this.options.onGestureSettled?.();
    }
  }
  readonly #applyIfActive = (active: ActiveHandleGesture): void => {
    if (this.#active === active) {
      this.#applyPendingSample(active);
    }
  };
  #discardPendingSample(): void {
    this.#pointerFrame.cancel();
    this.#pendingSample = undefined;
  }
  #updatePreviewBottom(maximumBottom: number | undefined): void {
    if (maximumBottom === undefined) {
      return;
    }
    this.#previewMaximumBottom = Math.max(
      this.#previewMaximumBottom ?? maximumBottom,
      maximumBottom,
    );
    this.options.layout?.updateBottom(this.#previewMaximumBottom);
  }
  public selectionGeometry(): readonly SelectedElementGeometry[] {
    return this.#geometry.read(
      this.options.sceneStore,
      this.options.selection(),
      this.options.model.revision,
    );
  }

  public editableSelection(): ReadonlySet<string> {
    this.selectionGeometry();
    return this.#geometry.editableIds;
  }

  #renderLockedSelection(): void {
    this.options.renderer.setLockedSelectionOverlayPath?.(
      lockedSelectionOutline(this.#geometry.lockedBounds, this.options.pageToScreen),
    );
  }
}

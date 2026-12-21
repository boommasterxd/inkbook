import type * as Scene from "./types";
import type * as Schema from "../../domain/schema/public";
import * as fadeController from "./presentation/element-fade-controller";
import * as runtime from "./scene-runtime";
import * as stats from "./instrumentation";
import { type PreparedScenePath, ScenePathCache } from "./content/path-cache";
import { type SceneFrameRendering, createSceneFrameRendering } from "./scene-frame-work";
import { DEFAULT_CAMERA } from "./constants";
import { DetachedSceneElementCache } from "./content/detached-element-cache";
import { SceneBackgroundController } from "./scene-background-controller";
import { SceneCommitCoordinator } from "./scene-commit-coordinator";
import { SceneContentRenderer } from "./content-renderer";
import { SceneContentScheduler } from "./scene-content-scheduler";
import { SceneDeltaCoordinator } from "./scene-delta-coordinator";
import { SceneDom } from "./scene-dom";
import { SceneElementPreviews } from "./presentation/scene-element-previews";
import { SceneFrameScheduler } from "./scene-frame-scheduler";
import { SceneFrameWriter } from "./scene-frame-writer";
import { SceneImageCropController } from "./scene-image-crop";
import { SceneLiveStrokeRenderer } from "./content/live-stroke-renderer";
import { SceneMotionController } from "./presentation/scene-motion-controller";
import { ScenePreviewInput } from "./presentation/scene-preview-input";
import { SceneResourcePolicy } from "./scene-resource-policy";
import { SceneSelectionController } from "./scene-selection-controller";
import { SceneTextController } from "./scene-text-controller";
import type { SceneToolCursorFrameReader } from "./tool-cursor";
import { SceneTransformPreviewController } from "./presentation/transform-preview-controller";
import { SceneVisibilityCoordinator } from "./scene-visibility-coordinator";
import { SceneVisibilityState } from "./visibility/visibility-state";
export class SvgSceneRenderer {
  readonly #selection = new SceneSelectionController(() => {
    runtime.assertSceneActive(this.#disposed);
    return {
      content: this.#content,
      writer: this.#frameWriter,
      schedule: () => this.#frames.schedule(),
    };
  });
  public readonly setSelectedElements = this.#selection.select;
  public readonly setSelectionHighlightsEnabled = this.#selection.highlights;
  public readonly setOverlayPath = this.#selection.overlay;
  public readonly setSelectionOverlayPath = this.#selection.outline;
  public readonly setLockedSelectionOverlayPath = this.#selection.lockedOutline;
  public readonly setSnapMarkerPath = this.#selection.snap;
  public readonly promoteVisible = this.#selection.promote;
  readonly #crop = new SceneImageCropController(
    () => [this.#dom, this.#stats, this.#camera, this.#content],
    () => this.#frames.schedule(),
  );
  public readonly beginImageCrop = this.#crop.begin;
  readonly #text = new SceneTextController(() => [this.#dom, this.#content]);
  public readonly textDocument: Document;
  public readonly beginTextEditing = this.#text.begin;
  public readonly waitForTextElement = this.#text.wait;
  public readonly setTextFonts = this.#text.setFonts;
  readonly #background: SceneBackgroundController;
  #camera: Scene.SceneCamera = DEFAULT_CAMERA;
  readonly #content: SceneContentRenderer;
  readonly #contentScheduler: SceneContentScheduler;
  #disposed = false;
  readonly #dom: SceneDom;
  readonly #frameWriter: SceneFrameWriter;
  readonly #rendering: SceneFrameRendering;
  readonly #frames: SceneFrameScheduler;
  readonly #sceneCommits: SceneCommitCoordinator;
  readonly #deltas: SceneDeltaCoordinator;
  public readonly setElementFade: fadeController.SceneElementFadeController["set"];
  public readonly clearElementFade: fadeController.SceneElementFadeController["clear"];
  readonly #stats: Scene.MutableSceneInstrumentation = stats.createInstrumentation();
  #layoutDirty = true;
  #layoutInvalidationVersion = 0;
  readonly #liveStroke: SceneLiveStrokeRenderer;
  readonly #motion: SceneMotionController;
  readonly #previewInput: ScenePreviewInput;
  readonly #resourcePolicy: SceneResourcePolicy;
  readonly #pathCache = new ScenePathCache();
  readonly #detachedCache = new DetachedSceneElementCache();
  readonly #elementPreviews: SceneElementPreviews;
  readonly #transformPreviews: SceneTransformPreviewController;
  readonly #scheduler: Scene.SceneRendererOptions["workScheduler"];
  #viewport: Scene.SceneViewport | undefined;
  readonly #visibilityCoordinator: SceneVisibilityCoordinator;
  readonly #visibility: SceneVisibilityState;
  public constructor(private readonly options: Scene.SceneRendererOptions) {
    runtime.validateSceneOptions(options);
    this.#scheduler = options.workScheduler;
    this.#background = new SceneBackgroundController(options.page, this.#scheduler, this.#stats);
    this.#frames = new SceneFrameScheduler(this.#scheduler, this.#stats, this.renderFrame);
    this.#dom = SceneDom.create({ ...options, instrumentation: this.#stats });
    this.textDocument = this.#dom.ownerDocument;
    this.#dom.onSurfaceInvalidated = (themeChanged) =>
      themeChanged === true ? this.invalidateLayout() : this.#frames.schedule();
    this.#frameWriter = new SceneFrameWriter(this.#dom, this.#background.cache, this.#stats, () => {
      this.#background.writeZoom(this.#frameWriter, this.#camera.zoom);
      this.#content.refreshSelectionFeedbackZoom();
    });
    this.#visibility = new SceneVisibilityState(options.store, this.#stats);
    this.#liveStroke = new SceneLiveStrokeRenderer(
      this.#dom.ownerDocument,
      this.#dom.liveStrokeGroup,
      (band) => this.#dom.placeLiveGroup("stroke", band),
      this.#stats,
    );
    this.#content = new SceneContentRenderer(
      this.#dom,
      options.store,
      this.#visibility,
      this.#pathCache,
      this.#stats,
      {
        detachedCache: this.#detachedCache,
        onPathsReady: () => this.#frames.schedule(),
        scheduler: this.#scheduler,
        zoom: () => this.#camera.zoom,
        canPrepareGeometry: () => this.#visibilityCoordinator.allowsMountedGeometryPreparation,
        takePreparedPath: (record) => this.#visibilityCoordinator.takePreparedPath(record),
      },
    );
    this.#contentScheduler = new SceneContentScheduler(this.#content, options);
    const { reducedMotion } = options;
    this.#motion = new SceneMotionController(this.#dom, this.#content, this.#stats, reducedMotion);
    this.#resourcePolicy = new SceneResourcePolicy(
      this.#pathCache,
      this.#motion,
      options.onResourceUsageChanged ?? (() => undefined),
      () => this.#visibilityCoordinator.previewMemoryUsage() + this.#dom.memoryUsage(),
      this.#detachedCache,
    );
    this.#elementPreviews = new SceneElementPreviews(this.#content, options.store);
    this.#transformPreviews = new SceneTransformPreviewController(this.#content, this.#camera);
    this.#visibilityCoordinator = new SceneVisibilityCoordinator(
      this.#content,
      this.#visibility,
      this.#resourcePolicy,
      this.#transformPreviews,
      this.#elementPreviews,
      {
        cache: this.#pathCache,
        onPrepared: () => this.#frames.schedule(),
        scene: options,
      },
    );
    this.#sceneCommits = new SceneCommitCoordinator(options.onSceneCommitted);
    this.#sceneCommits.markPending();
    this.#previewInput = this.createPreviewInput();
    this.#rendering = this.createFrameRendering();
    this.#deltas = new SceneDeltaCoordinator({
      commits: this.#sceneCommits,
      motion: this.#motion,
      previews: this.#previewInput.commits,
      routing: {
        content: this.#content,
        detachedCache: this.#detachedCache,
        invalidateVisibility: (reuse) => this.#visibilityCoordinator.invalidate(false, reuse),
        markOrderVisibilityDirty: () => this.#visibilityCoordinator.invalidateOrder(),
        pathCache: this.#pathCache,
        store: this.options.store,
        visibility: this.#visibility,
      },
      schedule: () => this.#frames.schedule(),
    });
    [this.setElementFade, this.clearElementFade] = fadeController.createFadeActions({
      assertActive: () => runtime.assertSceneActive(this.#disposed),
      content: this.#content,
      deltas: this.#deltas,
      motion: this.#motion,
      scheduler: this.#scheduler,
      schedule: () => this.#frames.schedule(),
    });
    this.#frames.schedule();
  }
  public get inputSurface(): HTMLDivElement {
    return this.#dom.inputSurface;
  }
  public get svg(): SVGSVGElement {
    return this.#dom.svg;
  }
  public readonly revealSurface = () => this.#dom.revealSurface();
  public readonly setZoomBlockSize = (value: number) => this.#dom.setZoomBlockSize(value);
  public get mountedCount(): number {
    return this.#content.mountedCount;
  }
  public applyDelta(delta: Scene.SceneStoreDelta): void {
    runtime.assertSceneActive(this.#disposed);
    if (
      this.#layoutDirty ||
      this.#background.dirty ||
      !this.#visibilityCoordinator.canReuseMembership
    ) {
      this.#visibility.membershipReuse.invalidate();
    }
    this.#deltas.apply(delta, this.#visibilityCoordinator);
    this.#elementPreviews.applyMounted(this.#content.takeCommittedPreviewIds());
    const removed = (id: string) => this.options.store.get(id) === undefined;
    this.#liveStroke.settleCommits(removed);
    this.#frameWriter.livePathCommits.settle(removed);
  }
  public get hasPendingSceneCommit(): boolean {
    return this.#sceneCommits.pending;
  }
  public get sceneCommitProof(): number | undefined {
    return this.#sceneCommits.proof;
  }
  public releaseInitialOverscan(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#visibilityCoordinator.setInitialVisibleOnly(false);
    this.#frames.schedule();
  }
  public setScrollPreloadMarginPx(value: number): void {
    runtime.assertSceneActive(this.#disposed);
    if (this.#visibilityCoordinator.setScrollPreloadMarginPx(value)) {
      this.#frames.schedule();
    }
  }
  public setActiveDocumentMemoryPressure(active: boolean): void {
    runtime.assertSceneActive(this.#disposed);
    this.#resourcePolicy.setActiveDocumentMemoryPressure(active);
    this.#visibilityCoordinator.setActiveDocumentMemoryPressure(active);
    if (this.#content.hasMountedWork) {
      this.#frames.schedule();
    }
  }
  public setDocumentPrewarmEnabled(enabled: boolean): void {
    runtime.assertSceneActive(this.#disposed);
    this.#visibilityCoordinator.setDocumentPrewarmEnabled(enabled);
  }
  public readonly memoryUsage = () => this.#resourcePolicy.memoryUsage();
  public beginPreviewCommit() {
    runtime.assertSceneActive(this.#disposed);
    return this.#previewInput.commits.begin();
  }
  public setCamera(camera: Scene.SceneCamera, viewport?: Scene.SceneViewport): void {
    runtime.validateCamera(camera);
    if (viewport !== undefined) {
      runtime.validateViewport(viewport);
      this.#layoutDirty = false;
    }
    const zoomChanged = camera.zoom !== this.#camera.zoom;
    const cameraChanged = zoomChanged || camera.x !== this.#camera.x;
    const viewportChanged =
      viewport !== undefined && !runtime.sameViewport(this.#viewport, viewport);
    if (!cameraChanged && !viewportChanged) {
      return;
    }
    const backgroundChanged = zoomChanged && this.#background.invalidateZoom();
    if (backgroundChanged || this.#visibilityCoordinator.initialVisibleOnly) {
      this.#sceneCommits.markPending();
    }
    if (viewportChanged) {
      this.#viewport = viewport;
      this.#frameWriter.invalidateCursorLayout();
    }
    if (cameraChanged) {
      this.#camera = camera;
      this.#crop.camera(camera);
      this.#frameWriter.setCamera(camera);
    }
    this.#visibilityCoordinator.setContext(camera, this.#viewport);
    this.#frames.schedule();
  }
  public readonly setViewport = (viewport: Scene.SceneViewport) =>
    this.setCamera(this.#camera, viewport);
  public readonly requestViewportFrame = () => this.#frames.schedule(false);
  public invalidateLayout(requestCommit = false): void {
    runtime.assertSceneActive(this.#disposed);
    this.#layoutInvalidationVersion += 1;
    this.#layoutDirty = true;
    this.#frameWriter.invalidateCursorLayout();
    if (requestCommit || this.#visibilityCoordinator.initialVisibleOnly) {
      this.#sceneCommits.markPending();
    }
    this.#frames.schedule();
  }
  public setPage(page: Schema.PageV1, height?: number): void {
    runtime.assertSceneActive(this.#disposed);
    if (!this.#background.setPage(page, height)) {
      return;
    }
    this.#sceneCommits.markPending();
    this.#frames.schedule();
  }
  public setMinimumBackgroundBlockSize(value: number): void {
    runtime.assertSceneActive(this.#disposed);
    if (!this.#background.setMinimumBlockSize(value)) {
      return;
    }
    this.#sceneCommits.markPending();
    this.#frames.schedule();
  }
  public setScheme(scheme: Scene.DocumentScheme): void {
    runtime.assertSceneActive(this.#disposed);
    this.#frameWriter.setScheme(scheme);
    this.#frames.schedule();
  }
  public requestToolCursorFrame(read: SceneToolCursorFrameReader): void {
    runtime.assertSceneActive(this.#disposed);
    this.#frameWriter.requestToolCursorFrame(read);
    this.#frames.schedule(false);
  }
  public moveToolCursor(x: number, y: number): void {
    runtime.assertSceneActive(this.#disposed);
    this.#frameWriter.moveToolCursor(x, y);
  }
  public setLivePath(path: Scene.LivePathState | null): void {
    runtime.assertSceneActive(this.#disposed);
    this.#frameWriter.setLivePath(path);
    this.#frames.schedule();
  }
  public updateLiveStroke(
    preview: Scene.SceneLiveStrokePreview,
    style: Schema.StrokeStyleV1,
    tool: Schema.StrokeElementV1["tool"],
  ): void {
    runtime.assertSceneActive(this.#disposed);
    this.#liveStroke.update(preview, style, tool);
  }
  public commitLivePath(id: string): void {
    runtime.assertSceneActive(this.#disposed);
    this.#frameWriter.commitLivePath(id);
    this.#frameWriter.livePathCommits.settle(this.#content.hasMounted);
    this.#frames.schedule();
  }
  public commitLiveStroke(id: string, prepared?: PreparedScenePath): void {
    runtime.assertSceneActive(this.#disposed);
    if (prepared !== undefined) {
      this.#pathCache.retainPreparedFromStore(id, prepared, this.options.store);
    }
    this.#liveStroke.commit(id, (band) => this.#dom.group(band));
    this.#frames.schedule();
  }
  public clearLiveStroke(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#liveStroke.clear();
  }
  public suppressMotionForNextDelta(ids: readonly string[]): void {
    runtime.assertSceneActive(this.#disposed);
    this.#motion.suppress(ids);
    this.#frames.schedule();
  }
  public interruptMotionForPointerDown(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#motion.interruptForPointerDown();
    this.#content.interruptMembershipFades();
  }
  public setReducedMotion(reduced: boolean): void {
    runtime.assertSceneActive(this.#disposed);
    this.#motion.setReducedMotion(reduced);
    this.#content.setReducedMotion(reduced);
    this.#frames.schedule();
  }
  public flushPointerFeedbackFrame(
    deadline = this.#scheduler.deadline(),
    refreshCursorLayout = false,
  ): void {
    runtime.assertSceneActive(this.#disposed);
    this.#crop.flush();
    if (refreshCursorLayout) {
      this.#frameWriter.readToolCursor(true);
    }
    this.#contentScheduler.prepareTranslation(this.#transformPreviews, deadline);
    this.#frameWriter.writePointerFeedback(
      this.#transformPreviews,
      this.#elementPreviews,
      this.#motion,
      deadline,
      () => this.#scheduler.now(),
      this.#viewport,
    );
  }
  public setPreviewTransform(
    ids: readonly string[],
    transform: string | null,
    version: number,
    strokeWidth: Scene.PreviewStrokeWidth = "scale",
    transformBounds?: Scene.PreviewBoundsTransform,
    matrix?: Parameters<ScenePreviewInput["setTransform"]>[5],
  ): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.setTransform(ids, transform, version, strokeWidth, transformBounds, matrix);
  }
  public clearPreviewTransforms(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.clear("transform");
  }
  public setElementPreviews(items: readonly Schema.InkElementV1[], frame: number): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.setElements(items, frame);
  }
  public setProgressiveElementPreviews(
    ids: readonly string[],
    materialize: (id: string) => Schema.InkElementV1 | undefined,
    version: number,
    feedback?: Parameters<ScenePreviewInput["setProgressiveElements"]>[3],
    mode?: Parameters<ScenePreviewInput["setProgressiveElements"]>[4],
  ): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.setProgressiveElements(ids, materialize, version, feedback, mode);
  }
  public clearProgressiveElementPreviews(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.clear("progressive");
  }
  public clearElementPreviews(): void {
    runtime.assertSceneActive(this.#disposed);
    this.#previewInput.clear("element");
  }
  public instrumentation(): Scene.SceneInstrumentationSnapshot {
    return this.#resourcePolicy.instrumentation(this.#stats, this.#background.cache);
  }
  public get layoutInvalidationVersion(): number {
    return this.#layoutInvalidationVersion;
  }
  public resetInstrumentation(): void {
    this.#resourcePolicy.resetInstrumentation(this.#stats, this.#background.cache);
  }
  public readonly mountedIds = (band: Scene.SceneBand) => this.#content.mountedIds(band);
  public replaceGeneration(): void {
    runtime.assertSceneActive(this.#disposed);
    if (this.#visibilityCoordinator.initialVisibleOnly) {
      this.#sceneCommits.markPending();
    }
    this.#frames.replaceGeneration();
    this.#visibilityCoordinator.invalidate();
    this.#frames.schedule();
  }
  public destroy(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#crop.release();
    this.#text.release();
    this.#frames.dispose();
    this.#visibilityCoordinator.release();
    this.#liveStroke.dispose();
    this.#frameWriter.release();
    this.#previewInput.commits.release();
    this.#motion.release();
    this.#deltas.release();
    this.#dom.release();
    this.#background.cache.clear();
    this.#content.release();
    this.#transformPreviews.release();
    this.#elementPreviews.release();
    this.#resourcePolicy.releaseCaches();
    this.#sceneCommits.release();
  }
  private readonly renderFrame = (frameTime: number, scene: boolean): void => {
    if (!scene) {
      this.#frameWriter.flushToolCursor();
      return;
    }
    if (this.#background.dirty || (this.#layoutDirty && !this.#visibility.membershipReuse.proven)) {
      this.#visibility.membershipReuse.invalidate();
    }
    this.#motion.expireSuppression();
    const startedAt = Number.isFinite(frameTime) ? frameTime : this.#scheduler.now();
    const deadline = this.#scheduler.deadline();
    if (this.#layoutDirty) {
      this.#viewport = this.#visibilityCoordinator.readViewport(
        this.options.layout,
        this.#viewport,
        this.#camera,
        this.#stats,
      );
      this.#layoutDirty = false;
    }
    this.#rendering.write(startedAt, deadline, this.#viewport, this.#camera);
  };
  private createFrameRendering(): SceneFrameRendering {
    return createSceneFrameRendering(
      this.#background,
      this.#frameWriter,
      [this.#content, this.#contentScheduler, this.#elementPreviews, this.#motion],
      this.#scheduler,
      () => [this.#viewport, this.#camera, this.#visibilityCoordinator],
      {
        visibility: this.#visibilityCoordinator,
        previewCommits: this.#previewInput.commits,
        transforms: this.#transformPreviews,
        text: this.#text,
        liveStroke: this.#liveStroke,
        crop: this.#crop,
        commits: this.#sceneCommits,
        frames: this.#frames,
        resources: this.#resourcePolicy,
        flushPointerFeedback: (deadline) => this.flushPointerFeedbackFrame(deadline),
      },
    );
  }
  private createPreviewInput(): ScenePreviewInput {
    return new ScenePreviewInput(this.#motion, this.#content, {
      camera: () => this.#camera,
      elements: this.#elementPreviews,
      schedule: () => this.#frames.schedule(),
      transforms: this.#transformPreviews,
      viewport: () => this.#viewport,
      visibility: this.#visibilityCoordinator,
    });
  }
}

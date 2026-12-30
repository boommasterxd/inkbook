import { InitialSceneReadiness, createSceneReadiness } from "./initial-scene-readiness";

import type { InkbookDeviceSettingsV2, InkbookSettingsV4 } from "../../../domain/settings/types";
import {
  LOCK_PRESENTATION_DURATION_MS,
  type LockedFitTransition,
  applyLockedFitLayout,
  restoreActiveLayout,
} from "./active-scene-lock";
import { type PendingEditorChrome, beginEditorChromeMount } from "./editor-chrome-loader";
import { applyActiveSceneDelta, createActiveSceneRenderer } from "./active-scene-renderer";
import {
  bindSceneScrollOwner,
  createInitialSceneRuntime,
  resolveActiveScrollOwner,
} from "./active-scene-runtime";
import type { ActiveEditorController } from "../active-editor/controller";
import { ActiveEditorLayout } from "../active-editor/layout/layout";
import type { ActiveEditorViewState } from "../active-editor/navigation/navigation";
import type { ActiveInkbookSceneOptions } from "./active-scene-types";
import { ActiveSceneChromeUpdates } from "./active-scene-chrome";
import { ActiveSceneMemoryBinding } from "./active-scene-memory";
import { ActiveScenePreviewHandoff } from "./active-scene-handoff";
import { ActiveScenePrewarmBinding } from "./active-scene-prewarm";
import type { ActiveSceneScrollBinding } from "./active-scene-scroll";
import { ActiveSceneTimeout } from "./active-scene-timeout";
import type { BrowserScrollElement } from "../../scrolling/index";
import type { ContextMenuAction } from "../../menus/index";
import type { EditableDocumentModel } from "../document-session/vault-document-session";
import type { ElementSceneStore } from "../active-editor/scene-store";
import type { InkbookColorScheme } from "../../theme/color-scheme";
import type { StoreDelta } from "../../../domain/store/public";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import type { TransitionScrollStability } from "../presentation/transition-scroll-stability";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { attachActiveSceneInputListeners } from "./active-scene-input";
import { createActiveSceneController } from "./active-scene-controller";
import { readNavigationLayout } from "../active-editor/navigation/navigation-layout";

export { ActiveScenePreviewHandoff } from "./active-scene-handoff";
export class ActiveInkbookScene {
  readonly #chrome: PendingEditorChrome;
  readonly #chromeHost: HTMLDivElement;
  readonly #container: HTMLDivElement;
  readonly #controller: ActiveEditorController;
  #disposed = false;
  readonly #editorChrome: HTMLDivElement;
  readonly #layout: ActiveEditorLayout;
  readonly #hostZoomScroll: ActiveInkbookSceneOptions["hostZoomScroll"];
  readonly #removeInputListeners: () => void;
  #lockLayoutTransition: LockedFitTransition | undefined;
  readonly #lockDelay: ActiveSceneTimeout;
  #lockGeneration = 0;
  #lockPromise: Promise<void> | undefined;
  #lockStartedAt: number | undefined;
  #preLockBlockSize: string | undefined;
  #preLockViewState: ActiveEditorViewState | undefined;
  readonly #previewHandoff: ActiveScenePreviewHandoff;
  readonly #model: EditableDocumentModel;
  readonly #memory: ActiveSceneMemoryBinding;
  readonly #prewarm: ActiveScenePrewarmBinding;
  readonly #onFirstStrokeCommitted: (() => void) | undefined;
  readonly #ownerDocument: Document;
  #firstStrokeCommitted = false;
  readonly #chromeUpdates = new ActiveSceneChromeUpdates();
  readonly #removeViewportListeners: () => void;
  #readyForInput = false;
  #surfaceFailed = false;
  #previewReady: Promise<void> = Promise.resolve();
  readonly #initialSceneReadiness = new InitialSceneReadiness();
  readonly #resolveReady: (ready: boolean) => void;
  readonly #renderer: SvgSceneRenderer;
  readonly #root: HTMLElement;
  readonly #workScheduler: WorkScheduler;
  readonly #store: ElementSceneStore;
  readonly #transitionScrollStability: TransitionScrollStability;
  readonly #unsubscribeStore: () => void;
  public readonly ready: Promise<boolean>;

  public constructor(options: ActiveInkbookSceneOptions) {
    this.#root = options.root;
    this.#ownerDocument = options.root.ownerDocument;
    this.#hostZoomScroll = options.hostZoomScroll;
    this.#workScheduler = options.workScheduler;
    this.#model = options.model;
    this.#onFirstStrokeCommitted = options.onFirstStrokeCommitted;
    const scrollOwner = options.scrollOwner?.() ?? resolveActiveScrollOwner(options.root);
    const ownerWindow = this.#ownerDocument.defaultView;
    if (ownerWindow === null) {
      throw new Error("The active scene requires an owning window.");
    }
    const scroll: { binding?: ActiveSceneScrollBinding } = {};
    const readScrollOwner = () => scroll.binding?.current() ?? scrollOwner;
    const initial = createInitialSceneRuntime(options, ownerWindow, readScrollOwner);
    const { elements } = initial;
    this.#transitionScrollStability = initial.stability;
    this.#chromeHost = elements.chromeHost;
    this.#container = elements.container;
    this.#editorChrome = elements.editorChrome;
    this.#previewHandoff = initial.handoff;
    this.#memory = new ActiveSceneMemoryBinding(options.model);
    this.#store = this.#memory.store;
    this.#lockDelay = new ActiveSceneTimeout(ownerWindow);

    let controller: ActiveEditorController | undefined;
    this.#renderer = createActiveSceneRenderer(options, () => controller, readScrollOwner, {
      container: this.#container,
      onSurfaceFailure: () => this.#failSurface(options.onLock),
      onResourceUsageChanged: this.#memory.evaluate,
      onSceneCommitted: () => this.#sceneCommitted(),
      reducedMotion: this.#previewHandoff.reducedMotion,
      store: this.#store,
    });
    this.#prewarm = new ActiveScenePrewarmBinding(options.root, (enabled) =>
      this.#renderer.setDocumentPrewarmEnabled(enabled),
    );
    this.#bindPreviewHandoff(options.releasePreview);
    this.#memory.attach(this.#renderer);
    this.#renderer.setScheme(options.scheme);
    this.#renderer.setSelectionHighlightsEnabled(options.selectionHighlightsEnabled ?? true);
    this.#controller = controller = createActiveSceneController(options, {
      container: this.#container,
      layout: () => this.#layout,
      renderer: this.#renderer,
      scrollOwner,
      store: this.#store,
      updateChrome: () => this.#updateChrome(),
    });
    const scrollBinding: ActiveSceneScrollBinding = bindSceneScrollOwner(
      scrollOwner,
      ownerWindow,
      options,
      this.#renderer,
      this.#controller,
      (owner) => this.#layout.consumeOwnZoomScroll(owner),
    );
    scroll.binding = scrollBinding;
    this.#removeViewportListeners = () => scrollBinding.dispose();
    this.#controller.setEnabled(false);
    this.#chrome = beginEditorChromeMount(this.#chromeHost, this.#controller.chromeProps());
    this.#removeInputListeners = attachActiveSceneInputListeners(
      this.#renderer,
      this.#controller,
      this.#root,
    );
    this.#layout = this.#createLayout(options, readScrollOwner);
    this.#unsubscribeStore = options.model.store.subscribe((delta) =>
      this.#applyDelta(delta, options.history.isReplaying),
    );
    const readiness = createSceneReadiness(
      this.#chrome,
      () => this.#disposed || this.#surfaceFailed,
      () => this.#layout.chromeMounted(),
    );
    this.#resolveReady = readiness.resolve;
    this.ready = readiness.ready;
  }

  #createLayout(
    options: ActiveInkbookSceneOptions,
    readScrollOwner: () => BrowserScrollElement,
  ): ActiveEditorLayout {
    return new ActiveEditorLayout({
      workScheduler: options.workScheduler,
      readHostGeometryRevision: () => options.hostZoomScroll?.geometryRevision ?? 0,
      beginScrollStability: () => this.#transitionScrollStability.begin(),
      chromeHost: this.#chromeHost,
      container: this.#container,
      onLayout: (layout) => this.#controller.setLayout(layout),
      onReady: () => {
        if (this.#initialSceneReadiness.markLayoutReady()) {
          this.#previewHandoff.prepareUnlockLayout();
          this.#renderer.invalidateLayout(true);
        }
      },
      onResize: (update) => {
        this.#hostZoomScroll?.cancel();
        return this.#controller.applyResize(update);
      },
      onZoom: (zoom) => {
        this.#hostZoomScroll?.cancel();
        this.#controller.setZoom(zoom);
      },
      page: () => options.model.page,
      renderer: this.#renderer,
      readResizeAnchor: (measurement) => this.#controller.readResizeAnchor(measurement),
      readNavigationLayout: () => readNavigationLayout(this.#container, readScrollOwner()),
      root: options.root,
      storeMaximumBottom: () => options.model.store.getMaximumBottom(),
    });
  }

  public disableInput(): void {
    this.#prewarm.setEnabled(false);
    this.#hostZoomScroll?.cancel();
    this.#controller.setEnabled(false);
    this.#layout.suspend();
    this.#beginLockTransition();
  }

  #bindPreviewHandoff(releasePreview: (() => void) | undefined): void {
    this.#previewHandoff.onSceneReveal = this.#renderer.revealSurface;
    this.#previewHandoff.onReducedMotionChange = this.#updateReducedMotion;
    this.#previewHandoff.onUnlockSettled = () => {
      if (!this.#disposed && !this.#surfaceFailed && this.#lockStartedAt === undefined) {
        releasePreview?.();
      }
    };
  }
  public enableInput(): void {
    if (!this.#readyForInput) {
      return;
    }
    this.#cancelLockTransition();
    this.#prewarm.setEnabled(true);
    this.#layout.resume();
    this.#controller.setEnabled(true);
  }
  public restoreAfterFailedLock(): void {
    if (this.#disposed || this.#surfaceFailed) {
      return;
    }
    this.#cancelLockTransition();
    this.#prewarm.setEnabled(true);
    this.#layout.resume();
  }
  public finishLock(): Promise<void> {
    if (this.#disposed || this.#root.ownerDocument !== this.#ownerDocument) {
      return Promise.resolve();
    }
    this.#beginLockTransition();
    if (this.#lockPromise === undefined) {
      const task = this.#finishLockTransition(this.#lockGeneration).catch((error: unknown) => {
        if (this.#lockPromise === task) {
          this.#lockPromise = undefined;
        }
        throw error;
      });
      this.#lockPromise = task;
    }
    return this.#lockPromise;
  }
  public dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#prewarm.dispose();
    this.#hostZoomScroll?.cancel();
    this.#lockGeneration += 1;
    this.#readyForInput = false;
    this.#resolveReady(false);
    this.#controller.setEnabled(false);
    this.#lockDelay.cancel();
    this.#lockLayoutTransition?.cancel();
    this.#lockLayoutTransition?.releaseViewportStability();
    this.#lockLayoutTransition = undefined;
    this.#layout.dispose();
    this.#unsubscribeStore();
    this.#removeViewportListeners();
    this.#removeInputListeners();
    this.#controller.dispose();
    this.#chrome.unmount();
    this.#memory.release();
    this.#renderer.destroy();
    this.#previewHandoff.dispose();
    this.#transitionScrollStability.dispose();
    this.#editorChrome.remove();
  }
  public executeAction(action: ContextMenuAction): void {
    if (!this.#surfaceFailed) {
      this.#controller.executeAction(action);
    }
  }
  public isActionAvailable(action: ContextMenuAction): boolean {
    return !this.#surfaceFailed && this.#controller.isActionAvailable(action);
  }
  public recordMarkdownHistory(): void {
    this.#controller.recordMarkdownHistory();
  }
  public getViewState(): ActiveEditorViewState | undefined {
    if (this.#disposed) {
      return undefined;
    }
    return this.#controller.getViewState();
  }

  public setScheme(scheme: InkbookColorScheme): void {
    this.#renderer.setScheme(scheme);
  }

  public setPreviewSource(source: string): void {
    if (this.#disposed) {
      return;
    }
    this.#previewReady = this.#previewHandoff.setPreviewSource(source);
  }

  public updateDeviceSettings(settings: InkbookDeviceSettingsV2): void {
    if (this.#disposed) {
      return;
    }
    this.#previewHandoff.updateMotion(settings.motion);
    this.#renderer.setScrollPreloadMarginPx(settings.scrollPreloadMarginPx);
    this.#root.dataset.inkbookMotion = settings.motion;
    this.#layout.updateMotion(settings.motion);
    this.#controller.updateDeviceSettings(settings);
    this.#updateChrome();
  }

  readonly #updateReducedMotion = (reduced: boolean): void => {
    this.#renderer.setReducedMotion(reduced);
    if (reduced) {
      this.#lockLayoutTransition?.finish();
      this.#lockDelay.cancel();
    }
  };

  public updateDrawingPreferences(settings: InkbookSettingsV4): void {
    if (this.#disposed) {
      return;
    }
    this.#controller.updateDrawingPreferences(settings);
    this.#renderer.setSelectionHighlightsEnabled(settings.selectionHighlightsEnabled);
  }

  #applyDelta(delta: StoreDelta, historyReplay: boolean): void {
    applyActiveSceneDelta(this.#renderer, delta, historyReplay);
    this.#memory.evaluate();
    this.#layout.contentChanged();
    this.#updateChrome();
    if (
      !this.#firstStrokeCommitted &&
      delta.changes.some(
        (change) => change.before === null && change.after?.element.kind === "stroke",
      )
    ) {
      this.#firstStrokeCommitted = true;
      this.#onFirstStrokeCommitted?.();
    }
  }

  #failSurface(onLock: () => void): void {
    if (this.#disposed || this.#surfaceFailed) {
      return;
    }
    this.#surfaceFailed = true;
    this.#prewarm.setEnabled(false);
    this.#readyForInput = false;
    this.#controller.setEnabled(false);
    this.#layout.suspend();
    this.#resolveReady(false);
    onLock();
  }
  #beginLockTransition(): void {
    if (
      this.#disposed ||
      this.#surfaceFailed ||
      this.#lockStartedAt !== undefined ||
      this.#root.ownerDocument !== this.#ownerDocument
    ) {
      return;
    }
    this.#prewarm.setEnabled(false);
    const ownerWindow = this.#root.ownerDocument.defaultView;
    if (ownerWindow === null) {
      return;
    }
    this.#lockStartedAt = ownerWindow.performance.now();
    this.#lockGeneration += 1;
    this.#preLockBlockSize =
      this.#previewHandoff.stopUnlockHeight() ?? this.#container.style.blockSize;
    this.#preLockViewState = this.#controller.getViewState();
    this.#lockLayoutTransition = applyLockedFitLayout({
      workScheduler: this.#workScheduler,
      anchor: this.#controller.readResizeAnchor(),
      applyResize: (update) => this.#controller.applyResize(update),
      beginScrollStability: (minimumRangeReserve) =>
        this.#transitionScrollStability.begin(minimumRangeReserve),
      container: this.#container,
      maximumBottom: this.#model.store.getMaximumBottom(),
      oldViewState: this.#preLockViewState,
      page: this.#model.page,
      reducedMotion: this.#previewHandoff.reducedMotion,
      restoreViewState: (state) => this.#controller.restoreViewState(state),
    });
  }

  #cancelLockTransition(): void {
    if (this.#lockStartedAt === undefined) {
      return;
    }
    this.#previewHandoff.restoreActiveSpacing();
    const transition = this.#lockLayoutTransition;
    transition?.cancel();
    this.#lockGeneration += 1;
    this.#lockDelay.cancel();
    this.#lockLayoutTransition = undefined;
    this.#lockPromise = undefined;
    this.#lockStartedAt = undefined;
    this.#container.style.removeProperty("transition");
    if (this.#preLockBlockSize !== undefined && this.#preLockViewState !== undefined) {
      restoreActiveLayout({
        anchor: this.#controller.readResizeAnchor(),
        applyResize: (update) => this.#controller.applyResize(update),
        container: this.#container,
        currentViewState: this.#controller.getViewState(),
        restoreViewState: (state) => this.#controller.restoreViewState(state),
        targetBlockSize: this.#preLockBlockSize,
        targetViewState: this.#preLockViewState,
      });
    }
    transition?.releaseViewportStability();
    this.#preLockBlockSize = undefined;
    this.#preLockViewState = undefined;
    this.#previewHandoff.releaseHiddenPreview();
  }

  async #finishLockTransition(generation: number): Promise<void> {
    const ownerWindow = this.#root.ownerDocument.defaultView;
    if (ownerWindow === null) {
      return;
    }
    const transition = this.#lockLayoutTransition;
    try {
      const elapsed = ownerWindow.performance.now() - (this.#lockStartedAt ?? 0);
      const reduced = this.#previewHandoff.reducedMotion;
      const remaining =
        reduced || this.#surfaceFailed ? 0 : Math.max(0, LOCK_PRESENTATION_DURATION_MS - elapsed);
      const animation = remaining > 0 ? this.#lockDelay.wait(remaining) : undefined;
      const firstPaint = animation && transition?.afterFirstPaint();
      await Promise.all([
        this.#previewReady,
        this.#previewHandoff.ensurePreviewReady(animation, firstPaint),
      ]);
      if (this.#disposed || generation !== this.#lockGeneration) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.#previewHandoff.handoffToPreview(this.#editorChrome, resolve, () => {
          transition?.finish();
        });
      });
    } finally {
      transition?.releaseViewportStability();
      if (this.#lockLayoutTransition === transition) {
        this.#lockLayoutTransition = undefined;
      }
      await this.#transitionScrollStability.waitForSettlement();
    }
  }

  #completePreviewHandoff(): void {
    if (this.#disposed || this.#surfaceFailed) {
      return;
    }
    this.#previewHandoff.ready(
      () => {
        if (this.#disposed || this.#surfaceFailed) {
          return;
        }
        this.#readyForInput = true;
        this.#controller.setEnabled(true);
        this.#renderer.inputSurface.focus({ preventScroll: true });
        this.#resolveReady(true);
        this.#renderer.releaseInitialOverscan();
      },
      () => this.#renderer.sceneCommitProof,
    );
  }

  #updateChrome(): void {
    // Obsidian can adopt the tab before disabling its old input surface.
    // The destination mounts its own chrome after this scene is released.
    if (this.#disposed || this.#chromeHost.ownerDocument !== this.#ownerDocument) {
      return;
    }
    this.#chromeUpdates.update(
      this.#chrome,
      this.#controller,
      this.#layout,
      this.#renderer.hasPendingSceneCommit,
    );
  }

  #sceneCommitted(): void {
    if (this.#surfaceFailed) {
      return;
    }
    this.#memory.evaluate();
    this.#layout.sceneCommitted();
    if (this.#chromeUpdates.pending) {
      this.#updateChrome();
    }
    if (!this.#renderer.hasPendingSceneCommit && this.#initialSceneReadiness.markSceneCommitted()) {
      this.#completePreviewHandoff();
    }
  }
}

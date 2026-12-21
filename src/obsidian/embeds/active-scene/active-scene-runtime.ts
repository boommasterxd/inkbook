import { type ActiveSceneScrollBinding, bindActiveSceneScrollOwner } from "./active-scene-scroll";
import {
  type BrowserScrollElement,
  browserScrollMetrics,
  createBrowserScrollDocumentPort,
  resolveScrollOwner,
} from "../../scrolling/index";
import type { ActiveEditorController } from "../active-editor/controller";
import type { ActiveEditorLayout } from "../active-editor/layout/layout";
import type { ActiveEditorZoomLayoutUpdate } from "../active-editor/navigation/navigation-types";
import type { ActiveInkbookSceneOptions } from "./active-scene-types";
import { ActiveScenePreviewHandoff } from "./active-scene-handoff";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import { TransitionScrollStability } from "../presentation/transition-scroll-stability";
import { createActiveSceneChromeElements } from "./active-scene-chrome";

export function applyActiveSceneZoomLayout(
  layout: ActiveEditorLayout,
  update: ActiveEditorZoomLayoutUpdate,
  host: Pick<ActiveInkbookSceneOptions, "hostZoomScroll" | "syncReadingScroll">,
  container: HTMLElement,
): number {
  const blockSize = layout.applyZoom(update);
  if (update.layout !== undefined && update.scrollTop !== undefined) {
    const { containerBounds, embedTopInScrollContent, scrollOwner } = update.layout;
    if (
      host.syncReadingScroll !== undefined &&
      blockSize > containerBounds.height &&
      update.scrollTop > embedTopInScrollContent + containerBounds.height
    ) {
      host.syncReadingScroll(scrollOwner);
    }
    host.hostZoomScroll?.retain(scrollOwner, update.scrollTop, {
      container,
      contentTop:
        (update.layout.containerBorderTop ?? update.layout.containerBounds.top) +
        update.layout.scrollTop,
    });
  } else {
    host.hostZoomScroll?.cancel();
  }
  return blockSize;
}

export function resolveActiveScrollOwner(root: HTMLElement): BrowserScrollElement {
  return (
    resolveScrollOwner(
      root,
      createBrowserScrollDocumentPort(root.ownerDocument),
      browserScrollMetrics,
    ) ?? root
  );
}

export function bindSceneScrollOwner(
  scrollOwner: BrowserScrollElement,
  ownerWindow: Window,
  options: ActiveInkbookSceneOptions,
  renderer: SvgSceneRenderer,
  controller: ActiveEditorController,
  reuseOwnScroll?: (owner: BrowserScrollElement) => boolean,
): ActiveSceneScrollBinding {
  return bindActiveSceneScrollOwner({
    initialOwner: scrollOwner,
    invalidate: () => renderer.invalidateLayout(),
    onScroll: () => controller.handleNativeScroll(),
    ...(reuseOwnScroll === undefined ? {} : { reuseOwnScroll }),
    ownerWindow,
    ...(options.scrollOwner === undefined ? {} : { provider: options.scrollOwner }),
    root: options.root,
    transfer: (owner) => {
      options.hostZoomScroll?.cancel();
      controller.transferScrollOwner(owner);
    },
  });
}

function createSceneScrollStability(
  root: HTMLElement,
  ownerWindow: Window,
  owner: () => BrowserScrollElement,
  rangeReserve: ActiveInkbookSceneOptions["scrollRangeReserve"],
  workScheduler: ActiveInkbookSceneOptions["workScheduler"],
): TransitionScrollStability {
  return new TransitionScrollStability({
    owner,
    ownerWindow,
    workScheduler,
    ...(rangeReserve === undefined ? {} : { rangeReserve }),
    root,
  });
}

export function createInitialSceneRuntime(
  options: ActiveInkbookSceneOptions,
  ownerWindow: Window,
  owner: () => BrowserScrollElement,
): {
  readonly elements: ReturnType<typeof createActiveSceneChromeElements>;
  readonly handoff: ActiveScenePreviewHandoff;
  readonly stability: TransitionScrollStability;
} {
  const stability = createSceneScrollStability(
    options.root,
    ownerWindow,
    owner,
    options.scrollRangeReserve,
    options.workScheduler,
  );
  const releaseInitialStability = stability.begin();
  try {
    options.root.classList.add("inkbook-root");
    options.root.dataset.inkbookMotion = options.deviceSettings.motion;
    const elements = createActiveSceneChromeElements(options.root);
    const handoff = createScenePreviewHandoff(
      elements,
      options,
      stability,
      releaseInitialStability,
    );
    return { elements, handoff, stability };
  } catch (error: unknown) {
    releaseInitialStability();
    stability.dispose();
    throw error;
  }
}

function createScenePreviewHandoff(
  elements: ReturnType<typeof createActiveSceneChromeElements>,
  options: ActiveInkbookSceneOptions,
  stability: TransitionScrollStability,
  initialScrollStabilityRelease: () => void,
): ActiveScenePreviewHandoff {
  options.setPreviewBackgroundWait?.(options.model.waitForBackground?.bind(options.model));
  return new ActiveScenePreviewHandoff({
    workScheduler: options.workScheduler,
    ...(options.ensurePreviewReady === undefined
      ? {}
      : { ensurePreviewReady: options.ensurePreviewReady }),
    onDispose: () => options.setPreviewBackgroundWait?.(undefined),
    beginScrollStability: () => stability.begin(),
    container: elements.container,
    editorChrome: elements.editorChrome,
    initialScrollStabilityRelease,
    motion: options.deviceSettings.motion,
    preview: options.preview,
    ...(options.initialEntrance === undefined ? {} : { initialEntrance: options.initialEntrance }),
    root: options.root,
    ...(options.setPreviewAspectRatio === undefined
      ? {}
      : { setPreviewAspectRatio: options.setPreviewAspectRatio }),
    ...(options.refreshPreview === undefined ? {} : { refreshPreview: options.refreshPreview }),
    ...(options.setPreviewSource === undefined
      ? {}
      : { setPreviewSource: options.setPreviewSource }),
  });
}

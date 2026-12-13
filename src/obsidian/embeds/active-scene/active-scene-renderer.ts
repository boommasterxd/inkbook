import type { ActiveEditorController } from "../active-editor/controller";
import type { ActiveInkbookSceneOptions } from "./active-scene-types";
import type { BrowserScrollElement } from "../../scrolling/index";
import type { ElementSceneStore } from "../active-editor/scene-store";
import type { StoreDelta } from "../../../domain/store/public";
import { SvgSceneRenderer } from "../../../rendering/scene/index";
import { createSceneInputHandlers } from "./active-scene-input";
import { readActiveSceneLayout } from "./active-scene-viewport";

interface ActiveSceneRendererPorts {
  readonly container: HTMLElement;
  readonly onSurfaceFailure: () => void;
  readonly onResourceUsageChanged: () => void;
  readonly onSceneCommitted: () => void;
  readonly reducedMotion: boolean;
  readonly store: ElementSceneStore;
}

export function createActiveSceneRenderer(
  options: ActiveInkbookSceneOptions,
  controller: () => ActiveEditorController | undefined,
  scrollOwner: () => BrowserScrollElement,
  scene: ActiveSceneRendererPorts,
): SvgSceneRenderer {
  return new SvgSceneRenderer({
    imageResource: (id) => options.model.imageResource?.(id),
    ...(options.localization === undefined
      ? {}
      : { accessibleName: options.localization.t("canvas.name") }),
    container: scene.container,
    surfaceThemeRoot: options.root,
    onSurfaceFailure: scene.onSurfaceFailure,
    workScheduler: options.workScheduler,
    deferInitialOverscan: true,
    scrollPreloadMarginPx: options.deviceSettings.scrollPreloadMarginPx,
    inputHandlers: createSceneInputHandlers(controller),
    isInputActive: () => options.model.isGestureActive?.() ?? true,
    waitForBackground: () => options.model.waitForBackground?.(),
    layout: {
      readViewport: () => {
        const snapshot = readActiveSceneLayout(scene.container, scrollOwner(), options.root);
        controller()?.adoptSceneLayout(snapshot.cursorLayout);
        return snapshot.viewport;
      },
    },
    page: options.model.page,
    onResourceUsageChanged: scene.onResourceUsageChanged,
    onSceneCommitted: scene.onSceneCommitted,
    reducedMotion: scene.reducedMotion,
    store: scene.store,
  });
}

export function applyActiveSceneDelta(
  renderer: SvgSceneRenderer,
  delta: StoreDelta,
  historyReplay: boolean,
): void {
  renderer.applyDelta({
    historyReplay,
    affected: delta.changes.map((change) => ({
      after: change.after?.element ?? null,
      afterBounds: change.after?.bounds ?? null,
      ...(change.after === null
        ? {}
        : {
            afterGeometryVersion: change.after.geometryVersion,
            afterPaintVersion: change.after.paintVersion,
          }),
      before: change.before?.element ?? null,
      beforeBounds: change.before?.bounds ?? null,
      domains: change.domains,
      id: change.id,
    })),
  });
}

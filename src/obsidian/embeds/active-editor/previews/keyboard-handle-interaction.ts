import { Localization, type Translator } from "../../../../domain/localization";
import {
  type SelectionFrameSession,
  type SelectionHandle,
  SelectionHandleSession,
  selectionOverlayGeometry,
} from "../../../../editor/selection/public";
import type { ActiveEditorControllerOptions } from "../controller-types";
import type { ActiveEditorHandleInteraction } from "./handle-interaction";
import type { PointV1 } from "../../../../domain/schema/public";
import type { PreparedElementHistory } from "../prepared-element-history";
import { commitHandlePreview } from "./handle-preview-commit";
import { rotatePointClockwise } from "../../../../domain/geometry/public";
import { selectionHandleAction } from "./selection-handle-action";

export interface KeyboardHandleOptions {
  readonly controller: ActiveEditorControllerOptions;
  readonly handles: ActiveEditorHandleInteraction;
  readonly preparedHistory: PreparedElementHistory;
  readonly frames: SelectionFrameSession;
  readonly selection: () => ReadonlySet<string>;
  readonly zoom: () => number;
  readonly settled: (committed: boolean) => void;
}

/** Discrete keyboard edits share the pointer handle planner and commit path. */
export class KeyboardHandleInteraction {
  readonly #options: KeyboardHandleOptions;
  readonly #settled = new Set<(committed: boolean) => void>();
  #session: SelectionHandleSession | undefined;
  #finish: ((committed: boolean) => void) | undefined;

  public constructor(options: KeyboardHandleOptions) {
    this.#options = options;
  }

  public get pending(): boolean {
    return this.#session !== undefined;
  }

  public subscribeSettled(listener: (committed: boolean) => void): () => void {
    this.#settled.add(listener);
    return () => this.#settled.delete(listener);
  }

  public choices(): readonly SelectionHandle[] {
    const selected = this.#options.handles.selectionGeometry();
    return (
      selectionOverlayGeometry(
        selected,
        this.#options.zoom(),
        null,
        this.#options.frames.current(selected),
      )?.handles ?? []
    );
  }

  public focus(index: number | null): void {
    this.#options.handles.setKeyboardFocus(index);
  }

  public cancel(): void {
    this.#session?.cancel();
    this.#finish?.(false);
    this.focus(null);
  }

  public step(index: number, delta: PointV1): void {
    if (this.pending) {
      return;
    }
    this.#finish?.(false);
    const { controller, frames, handles, preparedHistory } = this.#options;
    const selected = handles.selectionGeometry();
    if (selected.length === 0) {
      return;
    }
    const frame = frames.current(selected);
    const handle = index < 0 ? undefined : this.choices()[index];
    if (index >= 0 && handle === undefined) {
      return;
    }
    const action =
      handle === undefined
        ? { kind: "move" as const }
        : selectionHandleAction(handle, selected, frame);
    const start = handle?.point ?? { x: 0, y: 0 };
    const session = new SelectionHandleSession({
      action,
      elements: selected.map(({ element }) => element),
      geometry: selected,
      planner: controller.model.store,
      preparedFrame: frame,
      startPointer: start,
      snap: {
        features: { angles: false, bends: false, connections: false, structures: false },
        pointerType: "mouse",
        spatial: controller.sceneStore,
        targets: { get: (id, bounds) => controller.sceneStore.getSnapTarget(id, bounds) },
        zoom: this.#options.zoom(),
      },
    });
    const target =
      action.kind === "rotate"
        ? rotatePointClockwise(start, action.center, delta.x || delta.y)
        : { x: start.x + delta.x, y: start.y + delta.y };
    let deferred = false;
    let completed = false;
    this.#session = session;
    const finish = (committed: boolean): void => {
      if (completed) {
        return;
      }
      completed = true;
      if (this.#session === session) {
        this.#session = undefined;
      }
      if (this.#finish === finish) {
        this.#finish = undefined;
      }
      controller.selectionMoveLayout.finish(committed);
      handles.renderSelection();
      this.#options.settled(committed);
      for (const listener of this.#settled) {
        listener(committed);
      }
    };
    this.#finish = finish;
    controller.selectionMoveLayout.begin();
    try {
      session.update(target);
      deferred = commitHandlePreview(
        {
          active: {
            frame,
            selectedIds: handles.editableSelection(),
            session,
          },
          history: controller.history,
          layout: { finish },
          preparedHistory,
          renderer: controller.renderer,
          selectionFrames: frames,
          previewMaximumBottom: undefined,
        },
        () => {
          if (this.#session === session) {
            this.#session = undefined;
          }
        },
      );
    } catch {
      session.cancel();
    } finally {
      if (!deferred) {
        finish(false);
      }
    }
  }
}

export function keyboardHandleName(
  handle: SelectionHandle | undefined,
  t: Translator = new Localization().t,
): string {
  switch (handle?.kind) {
    case "scale":
      return t("canvas.resize", { position: t(`canvas.position_${handle.position}`) });
    case "rotate":
      return t("canvas.rotate");
    case "linear-endpoint":
      return t("canvas.line_endpoint", { endpoint: t(`canvas.endpoint_${handle.endpoint}`) });
    case "linear-bend":
      return t("canvas.line_bend");
    case "coordinate-origin":
      return t("canvas.coordinate_origin");
    case "coordinate-axis":
      return t("canvas.coordinate_axis", { index: handle.axisIndex + 1 });
    case "table-header":
      return t("canvas.table_header");
    case "table-column":
      return t("canvas.table_separator", { index: handle.separatorIndex + 1 });
    case undefined:
    default:
      return t("canvas.move");
  }
}

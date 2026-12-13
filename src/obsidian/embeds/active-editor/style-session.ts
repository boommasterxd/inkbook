import type {
  SelectedElementGeometry,
  SelectionFrameSession,
} from "../../../editor/selection/public";
import {
  StylePreviewPresentation,
  type StyleSliderPreviewOptions,
} from "./style-preview-presentation";
import {
  createActiveEditorStyleControls,
  createActiveEditorStyleIcon,
  createActiveShapeIcon,
  createSelectionStyleReplacement,
  updateSessionToolDefaults,
} from "./controller-styles";
import {
  editableSelectedElements,
  editableSelection,
  selectedElements,
} from "./controller-elements";
import type { ActiveEditorHistory } from "./history";
import type { ActiveShapeIconState } from "../../../rendering/ui/icon-ids";
import type { EditorTool } from "../../../editor/input/index";
import type { ElementSceneStore } from "./scene-store";
import type { ElementStore } from "../../../domain/store/public";

import type { InkElementV1 } from "../../../domain/schema/public";
import { Localization } from "../../../domain/localization";
import type { PreparedElementHistory } from "./prepared-element-history";
import type { StyleControl } from "../../menus/editor-menu-types";
import { StylePreviewCoordinator } from "./style-preview-coordinator";
import type { ToolDefaultsV1 } from "../../../domain/settings/types";
import type { ToolbarStyleIconState } from "../../../rendering/ui/index";
import type { TransformSliceScheduler } from "../../../editor/selection/transform/transforms";

export interface ActiveEditorStyleSessionOptions {
  readonly iconOverride?: (tool: EditorTool) => ToolbarStyleIconState | undefined;
  readonly controlsOverride?: () => readonly StyleControl[] | undefined;
  readonly applyOverride?: (id: string, value: boolean | number | string) => boolean;
  readonly fontOptions?: () => readonly { readonly label: string; readonly value: string }[];
  readonly defaults: ToolDefaultsV1;
  readonly localization?: Localization | undefined;
  readonly history: ActiveEditorHistory;
  readonly onSelectionGeometryChanged: () => void;
  readonly onStateChanged: () => void;
  readonly sceneStore: ElementSceneStore;
  readonly selection: () => ReadonlySet<string>;
  /** Supply only when membership changes replace the owner's selection identity. */
  readonly selectionIdentity?: () => object;
  readonly selectionFrames?: SelectionFrameSession;
  readonly store: ElementStore;
  readonly preparedHistory?: PreparedElementHistory;
  readonly isEnabled?: () => boolean;
  readonly preview?: StyleSliderPreviewOptions;
}

export class ActiveEditorStyleSession {
  readonly #options: ActiveEditorStyleSessionOptions;
  #defaults: ToolDefaultsV1;
  public readonly localization: Localization;
  readonly #releaseLocalization: () => void;
  readonly #history: ActiveEditorHistory;
  readonly #onSelectionGeometryChanged: () => void;
  readonly #onStateChanged: () => void;
  readonly #sceneStore: ElementSceneStore;
  readonly #selection: () => ReadonlySet<string>;
  readonly #selectionIdentity: (() => object) | undefined;
  readonly #unsubscribeStore: (() => void) | undefined;
  #selectedControls:
    { readonly identity: object; readonly controls: readonly StyleControl[] } | undefined;
  #disposed = false;
  #editableCache:
    | {
        readonly source: ReadonlySet<string>;
        readonly version: number;
        readonly value: ReadonlySet<string>;
      }
    | undefined;
  readonly #selectionFrames: SelectionFrameSession | undefined;
  readonly #store: ElementStore;
  readonly #preparedHistory: PreparedElementHistory | undefined;
  readonly #isEnabled: () => boolean;
  readonly #preview: StylePreviewCoordinator | undefined;

  public constructor(options: ActiveEditorStyleSessionOptions) {
    this.#options = options;
    this.#defaults = structuredClone(options.defaults);
    this.localization = options.localization ?? new Localization();
    this.#releaseLocalization = this.localization.subscribe(() => this.invalidateSelection());
    this.#history = options.history;
    this.#onSelectionGeometryChanged = options.onSelectionGeometryChanged;
    this.#onStateChanged = options.onStateChanged;
    this.#sceneStore = options.sceneStore;
    this.#selection = options.selection;
    this.#selectionIdentity = options.selectionIdentity;
    this.#selectionFrames = options.selectionFrames;
    this.#store = options.store;
    this.#preparedHistory = options.preparedHistory;
    this.#isEnabled = options.isEnabled ?? (() => true);
    this.#unsubscribeStore =
      options.selectionIdentity === undefined
        ? undefined
        : this.#store.subscribe(() => this.invalidateSelection());
    this.#preview = this.#createPreview();
  }

  public dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#preview?.dispose();
    this.#unsubscribeStore?.();
    this.#releaseLocalization();
    this.invalidateSelection();
  }

  public invalidateSelection(): void {
    this.#selectedControls = undefined;
    this.#preview?.invalidate();
  }

  public preview(_tool: EditorTool, id: string, value: boolean | number | string): void {
    if (
      this.#disposed ||
      !this.#isEnabled() ||
      id !== "text-font-size" ||
      this.#selection().size === 0
    ) {
      return;
    }
    if (this.#options.controlsOverride?.() !== undefined) {
      return;
    }
    this.#preview?.preview(id, value);
  }

  public cancelPreview(): void {
    this.#preview?.cancel();
  }

  public get defaults(): ToolDefaultsV1 {
    return this.#defaults;
  }

  public presentation(tool: EditorTool): {
    readonly controls: readonly StyleControl[];
    readonly icon: ToolbarStyleIconState;
    readonly selectionArea: ToolDefaultsV1["select"]["area"];
    readonly shapeIcon: ActiveShapeIconState;
  } {
    const resolveControls = () => this.#controls(tool);
    let controls: readonly StyleControl[] | undefined;
    return {
      get controls() {
        return (controls ??= resolveControls());
      },
      icon: this.#options.iconOverride?.(tool) ?? createActiveEditorStyleIcon(this.#defaults, tool),
      selectionArea: this.#defaults.select.area,
      shapeIcon: createActiveShapeIcon(this.#defaults),
    };
  }

  #controls(tool: EditorTool): readonly StyleControl[] {
    const override = this.#options.controlsOverride?.();
    if (override !== undefined) {
      return override;
    }
    const selection = this.#selection();
    const identity = this.#disposed ? undefined : this.#selectionIdentity?.();
    if (
      selection.size > 0 &&
      identity !== undefined &&
      this.#selectedControls?.identity === identity
    ) {
      return this.#selectedControls.controls;
    }
    this.invalidateSelection();
    const selected = selectedElements(this.#sceneStore, selection);
    const elements = selected.filter((element) => element.locked !== true);
    if (selected.length > 0 && elements.length === 0) {
      return [];
    }
    const controls = createActiveEditorStyleControls(
      {
        defaults: this.#defaults,
        selection: elements,
        tool,
      },
      this.localization.t,
      this.#options.fontOptions?.(),
    );
    if (identity !== undefined && elements.length > 0) {
      this.#selectedControls = { identity, controls };
    }
    return controls;
  }

  public apply(tool: EditorTool, id: string, value: boolean | number | string): void {
    if (this.#disposed || !this.#isEnabled()) {
      return;
    }
    if (this.#preview?.commit(id, value)) {
      return;
    }
    this.cancelPreview();
    if (this.#options.applyOverride?.(id, value)) {
      return;
    }
    const sourceSelection = this.#selection();
    const selection = this.#editableSelection();
    if (sourceSelection.size > 0 && selection.size === 0) {
      return;
    }
    if (selection.size > 0 && this.#preparedHistory !== undefined) {
      if (tool === "select" && (id === "selection-area" || id === "selection-inclusion")) {
        return;
      }
      this.#preparedHistory.commitStyle({
        selection,
        controlId: id,
        value,
        isCurrent: () => this.#selection() === sourceSelection,
        frameEffect: (previous, replacements, scheduler) =>
          this.#prepareFrameEffect(previous, replacements, scheduler, id),
        onCompleted: (committed) => {
          if (committed) {
            this.#onSelectionGeometryChanged();
          }
        },
      });
      return;
    }
    if (this.#applySelectionStyle(tool, id, value)) {
      return;
    }
    const defaults = updateSessionToolDefaults(this.#defaults, tool, id, value);
    if (defaults === this.#defaults) {
      return;
    }
    this.#defaults = defaults;
    this.#onStateChanged();
  }

  #createPreview(): StylePreviewCoordinator | undefined {
    const options = this.#options.preview;
    const history = this.#preparedHistory;
    if (!options || !history) {
      return undefined;
    }
    const presentation = new StylePreviewPresentation(options, this.#selectionFrames);
    return new StylePreviewCoordinator({
      scheduler: options.workScheduler,
      selection: () => this.#editableSelection(),
      mutationVersion: () => this.#store.mutationVersion,
      prepare: (request, signal) => history.prepareStyle(request, signal),
      present: (prepared, signal) => presentation.render(prepared, signal),
      clear: (committed) => {
        presentation.clear(committed);
        if (!this.#disposed) {
          this.#onSelectionGeometryChanged();
        }
      },
      commit: (request, prepared, completed) =>
        history.commitStyle(
          {
            ...request,
            frameEffect: (previous, replacements, scheduler) =>
              this.#prepareFrameEffect(previous, replacements, scheduler, request.controlId),
            onCompleted: () => undefined,
            onSettled: completed,
          },
          prepared,
          options.renderer.beginPreviewCommit?.(),
        ),
    });
  }

  #applySelectionStyle(tool: EditorTool, id: string, value: boolean | number | string): boolean {
    const elements = editableSelectedElements(this.#sceneStore, this.#selection());
    if (elements.length === 0) {
      return false;
    }
    if (tool === "select" && (id === "selection-area" || id === "selection-inclusion")) {
      return true;
    }
    const replacement = createSelectionStyleReplacement(elements, id, value);
    if (replacement !== null) {
      const complete = completeReplacement(replacement.replacements, this.#store);
      const frame = this.#selectionFrames?.current(selectedGeometry(elements, this.#store)) ?? null;
      const effect = this.#selectionFrames?.rebase(frame, replacement.replacements);
      if (
        complete !== null &&
        this.#history.replace(complete.previous, complete.replacements, effect)
      ) {
        this.#onSelectionGeometryChanged();
      }
    }
    return true;
  }

  #editableSelection(): ReadonlySet<string> {
    const source = this.#selection();
    const version = this.#store.mutationVersion;
    if (this.#editableCache?.source === source && this.#editableCache.version === version) {
      return this.#editableCache.value;
    }
    const value = editableSelection(this.#sceneStore, source);
    this.#editableCache = { source, version, value };
    return value;
  }

  async #prepareFrameEffect(
    previous: readonly InkElementV1[],
    replacements: readonly InkElementV1[],
    scheduler: TransformSliceScheduler,
    controlId: string,
  ) {
    if (this.#selectionFrames === undefined) {
      return undefined;
    }
    if (
      [
        "color",
        "opacity",
        "outline-color",
        "outline-style",
        "outline-opacity",
        "fill-color",
        "fill-opacity",
      ].includes(controlId)
    ) {
      return undefined;
    }
    const geometry: SelectedElementGeometry[] = [];
    for (const element of previous) {
      if (scheduler.isCancelled?.()) {
        return undefined;
      }
      if (scheduler.shouldYield()) {
        // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
        await scheduler.yieldControl();
        if (scheduler.isCancelled?.()) {
          return undefined;
        }
      }
      const bounds = this.#store.get(element.id)?.bounds;
      if (bounds !== undefined) {
        geometry.push({ bounds, element });
      }
    }
    const frame = await this.#selectionFrames.currentTimeSliced(geometry, scheduler);
    return this.#selectionFrames.rebaseTimeSliced(frame, replacements, scheduler);
  }
}

function selectedGeometry(
  elements: readonly InkElementV1[],
  store: ElementStore,
): SelectedElementGeometry[] {
  const geometry: SelectedElementGeometry[] = [];
  for (const element of elements) {
    const bounds = store.get(element.id)?.bounds;
    if (bounds !== undefined) {
      geometry.push({ bounds, element });
    }
  }
  return geometry;
}

function completeReplacement(
  requested: readonly InkElementV1[],
  store: ElementStore,
): {
  readonly previous: readonly InkElementV1[];
  readonly replacements: readonly InkElementV1[];
} | null {
  const plan = store.planReplacements(requested, { protectLocked: true });
  if (plan === null) {
    return null;
  }
  const previous = plan.elements.map(({ id }) => {
    const record = store.get(id);
    if (record === undefined) {
      throw new Error(`Missing style replacement source: ${id}`);
    }
    return record.element;
  });
  return { previous, replacements: plan.elements };
}

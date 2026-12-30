import type { InkElementV1, PointV1 } from "../../domain/schema/public";
import {
  type ReplacementWorkOptions,
  type SelectionReplacementPlanner,
  exceedsExactPreviewWork,
  exceedsSynchronousReplacementWork,
} from "./selection-work-budget";
import {
  type ScaleFactors,
  type TransformSliceScheduler,
  createElementRotation,
  createElementTranslation,
  moveSelection,
  rotateSelection,
} from "./transform/transforms";
import type {
  SelectionCommitPreparation,
  SelectionHandleAction,
  SelectionHandlePreview,
  SelectionHandleSessionOptions,
  SelectionHandleUpdateOptions,
  SelectionPreviewTransform,
  SelectionSnapGuide,
  SelectionSnapPorts,
  TimeSlicedSelectionCommitPreparation,
} from "./handle-types";
import { type TextReflowSession, createTextReflowSession } from "./transform/text-reflow-session";
import {
  emptyHandlePreview,
  materializeHandleTimeSliced,
} from "./transform/scheduled-handle-materialization";
import {
  materializeTargetedHandle,
  selectedHandleTarget,
} from "./transform/targeted-handle-action";
import {
  selectionHandleSnapGuide,
  selectionRotationDelta,
} from "./transform/handle-snap-resolution";
import { HandleSnapLookup } from "./transform/handle-snap-lookup";
import { SelectionScaleGesture } from "./transform/selection-scale";
import type { SnapCandidate } from "../snapping/snap-candidate";
import { TextScaleCommitReflow } from "./transform/text-scale-commit-reflow";
import { assertFiniteHandlePoint } from "./transform/handle-session-validation";

export type { SelectionReplacementPlanner } from "./selection-work-budget";
export type {
  SelectionCommitPreparation,
  SelectionHandleAction,
  SelectionHandlePreview,
  SelectionHandleSessionOptions,
  SelectionPreviewTransform,
  SelectionSnapGuide,
  SelectionSnapPorts,
  TimeSlicedSelectionCommitPreparation,
} from "./handle-types";

const USER_REPLACEMENT = Object.freeze({ protectLocked: true });
const DEFAULT_REPLACEMENT_WORK = Object.freeze({ includeReverseDependencies: true });
const MOVE_REPLACEMENT_WORK = Object.freeze({
  includeReverseDependencies: true,
  countStrokeSamples: false,
});
const TABLE_SEPARATOR_REPLACEMENT_WORK = Object.freeze({ includeReverseDependencies: false });
export class SelectionHandleSession {
  readonly #affineScalePreview: boolean;
  readonly #action: SelectionHandleAction;
  readonly #elements: readonly InkElementV1[];
  readonly #planner: SelectionReplacementPlanner;
  readonly #requiresConnectionPreparation: () => boolean;
  readonly #scale: SelectionScaleGesture | undefined;
  readonly #textReflow: TextReflowSession | undefined;
  readonly #textScaleReflow: TextScaleCommitReflow;
  readonly #snapLookup: HandleSnapLookup;
  readonly #onPreviewReady: SelectionHandleSessionOptions["onPreviewReady"];
  readonly #snap: SelectionSnapPorts | undefined;
  #snapFeatures: SelectionSnapPorts["features"];
  readonly #startPointer: PointV1;
  #cancelled = false;
  #currentPointer: PointV1;
  #generation = 0;
  #preview: SelectionHandlePreview;
  #snapCandidate: SnapCandidate | null = null;
  #uniformScale: boolean;
  #valid = true;

  public constructor(options: SelectionHandleSessionOptions) {
    if (options.elements.length === 0) {
      throw new RangeError("A handle session needs a selection.");
    }
    assertFiniteHandlePoint(options.startPointer);
    this.#affineScalePreview =
      options.action.kind === "scale" &&
      options.elements.some(({ kind }) => kind === "stroke" || kind === "text");
    this.#action = options.action;
    this.#elements = options.elements;
    this.#planner = options.planner;
    this.#requiresConnectionPreparation = options.requiresConnectionPreparation ?? (() => false);
    this.#scale =
      options.action.kind === "scale"
        ? new SelectionScaleGesture(options.action, options.elements, options.startPointer, options)
        : undefined;
    this.#snap = options.snap;
    this.#snapLookup = new HandleSnapLookup(options.action, options.snap);
    this.#onPreviewReady = options.onPreviewReady;
    const previewReady = () => {
      this.#preview = this.#createPreview();
      this.#onPreviewReady?.(this.#preview);
    };
    this.#textScaleReflow = new TextScaleCommitReflow(options, this.#scale, previewReady);
    const only = options.elements.length === 1 ? options.elements[0] : undefined;
    this.#textReflow = createTextReflowSession(
      only,
      options.reflowText,
      options.action.kind === "scale" && options.action.position.startsWith("middle-"),
      previewReady,
    );
    this.#snapFeatures = options.snap?.features;
    this.#startPointer = options.startPointer;
    this.#currentPointer = options.startPointer;
    this.#uniformScale = options.uniformScale ?? false;
    if ("elementId" in options.action) {
      selectedHandleTarget(options.elements, options.action.elementId);
    }
    this.#preview = emptyHandlePreview();
  }

  public get preview(): SelectionHandlePreview {
    return this.#preview;
  }

  public get generation(): number {
    return this.#generation;
  }

  public createScalePreviewMaterializer(): ((element: InkElementV1) => InkElementV1) | undefined {
    const scale = this.#scale;
    const { transform } = this.#preview;
    if (scale === undefined || transform?.kind !== "scale") {
      return undefined;
    }
    if (this.#preview.textScaleBasis !== undefined) {
      return this.#textScaleReflow.materializer();
    }
    const pointer = this.#currentPointer;
    const uniform = this.#uniformScale;
    const factors = scale.factorsAt(pointer, uniform);
    const translate = createElementTranslation(transform.delta);
    return (element) => translate(scale.materializeOne(element, pointer, uniform, factors));
  }

  public cancel(): void {
    this.#textScaleReflow.cancel();
    this.#textReflow?.dispose();
    this.#snapLookup.cancel();
    this.#cancelled = true;
    this.#generation += 1;
    this.#snapCandidate = null;
    this.#preview = emptyHandlePreview();
  }

  public update(
    pointer: PointV1,
    options: SelectionHandleUpdateOptions = {},
  ): SelectionHandlePreview {
    this.#assertActive();
    assertFiniteHandlePoint(pointer);
    this.#textScaleReflow.cancelCommit();
    this.#currentPointer = pointer;
    if (options.uniformScale !== undefined) {
      this.#uniformScale = options.uniformScale;
    }
    if (options.snapFeatures !== undefined) {
      this.#snapFeatures = options.snapFeatures;
    }
    this.#generation += 1;
    if (!this.#hasChanged()) {
      (this.#textReflow ?? this.#textScaleReflow).restore();
    }
    this.#updateSnapCandidate();
    this.#preview = this.#createPreview();
    return this.#preview;
  }

  public prepareCommit(): SelectionCommitPreparation {
    this.#assertActive();
    this.#updateSnapCandidate();
    this.#preview = this.#createPreview();
    if (!this.#hasChanged() || !this.#valid) {
      return { status: "noop" };
    }
    if (this.#requiresTimeSlicedCommit()) {
      return { status: "time-sliced-required" };
    }
    try {
      const plan = this.#planner.planReplacements(this.#materializeDirect(), USER_REPLACEMENT);
      if (plan === null) {
        return { status: "noop" };
      }
      return { previous: this.#elements, replacements: plan.replacements, status: "ready" };
    } catch (error: unknown) {
      if (this.#affineScalePreview && error instanceof RangeError) {
        return { status: "noop" };
      }
      throw error;
    }
  }

  public preparedScaleFrame(elements: readonly InkElementV1[]) {
    return this.#scale?.preparedFrame(elements);
  }

  public async prepareCommitTimeSliced(
    scheduler: TransformSliceScheduler,
  ): Promise<TimeSlicedSelectionCommitPreparation> {
    this.#assertActive();
    if (!this.#hasChanged() || !this.#valid) {
      return { status: "noop" };
    }
    const generation = this.#generation;
    const snap = await this.#snapLookup.settle();
    if (snap === "cancelled" || this.#preparationCancelled(scheduler, generation)) {
      return { status: "cancelled" };
    }
    this.#snapCandidate = snap;
    this.#preview = this.#createPreview();
    const pointer = this.#currentPointer;
    if (this.#textReflow !== undefined || this.#textScaleReflow.live) {
      const text = await (this.#textReflow ?? this.#textScaleReflow).settle();
      return text === null || this.#preparationCancelled(scheduler, generation)
        ? { status: "cancelled" }
        : { previous: this.#elements, replacements: [text], status: "ready" };
    }
    const materialized = await this.#materializeTimeSliced(scheduler, generation, pointer);
    if (materialized === null) {
      return { status: "cancelled" };
    }
    // The model prepares and validates one version-bound transaction before adoption.
    // Replanning here would repeat sample validation and connection propagation.
    return { previous: this.#elements, replacements: materialized, status: "ready" };
  }

  #createPreview(): SelectionHandlePreview {
    if (!this.#hasChanged()) {
      return emptyHandlePreview();
    }
    if (this.#textReflow !== undefined) {
      const text = this.#requiredScale().materialize(this.#currentPointer, false)[0]!;
      if (text.kind !== "text") {
        throw new Error("Text resize must preserve the field kind.");
      }
      this.#textReflow.request(text);
      this.#valid = true;
      return { ...this.#textReflow.preview(), snapGuide: this.#snapGuide() };
    }
    if (
      this.#affineScalePreview ||
      this.#requiresConnectionPreparation() ||
      exceedsExactPreviewWork(this.#elements, this.#planner, this.#replacementWorkOptions())
    ) {
      this.#valid = true;
      const native = this.#textScaleReflow.preview(this.#currentPointer, this.#uniformScale);
      if (native !== null) {
        return { ...native, snapGuide: this.#snapGuide() };
      }
      const transform = this.#previewTransform(true);
      const replacements =
        "elementId" in this.#action ? [this.#replaceActionTargetAt(this.#currentPointer)] : [];
      return this.#handlePreview(replacements, true, transform);
    }
    try {
      const planned = this.#planner.planReplacements(this.#materializeDirect(), USER_REPLACEMENT);
      const transform = this.#previewTransform(false);
      this.#valid = planned !== null;
      return this.#handlePreview(planned?.elements ?? [], false, transform);
    } catch (error: unknown) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      this.#valid = false;
      return emptyHandlePreview();
    }
  }

  #handlePreview(
    exactElements: readonly InkElementV1[],
    exactPreviewTruncated: boolean,
    transform: SelectionPreviewTransform | null,
  ): SelectionHandlePreview {
    return {
      exactElements,
      exactPreviewTruncated,
      previewFrame: this.#scale?.previewFrame ?? null,
      snapCandidate: this.#snapCandidate,
      snapGuide: this.#snapGuide(),
      transform,
    };
  }

  #materializeDirect(): InkElementV1[] {
    if (this.#action.kind === "move") {
      return moveSelection(this.#elements, this.#translationAt(this.#currentPointer));
    }
    if (this.#action.kind === "scale") {
      return this.#requiredScale().materialize(this.#currentPointer, this.#uniformScale);
    }
    if (this.#action.kind === "rotate") {
      return rotateSelection(
        this.#elements,
        this.#action.center,
        this.#rotationDeltaAt(this.#currentPointer),
      );
    }
    return [this.#replaceActionTargetAt(this.#currentPointer)];
  }

  async #materializeTimeSliced(
    scheduler: TransformSliceScheduler,
    generation: number,
    pointer: PointV1,
  ): Promise<InkElementV1[] | null> {
    const scaleFactors =
      this.#action.kind === "scale" && this.#elements.length > 1
        ? this.#requiredScale().factorsAt(pointer, this.#uniformScale)
        : undefined;
    if (this.#preparationCancelled(scheduler, generation)) {
      return null;
    }
    return materializeHandleTimeSliced({
      elements: this.#elements,
      scale: this.#scale,
      pointer,
      uniformScale: this.#uniformScale,
      factors: scaleFactors,
      materialize: this.#materializer(scaleFactors, pointer),
      textReflow: this.#textScaleReflow,
      scheduler: {
        isCancelled: () => this.#preparationCancelled(scheduler, generation),
        shouldYield: scheduler.shouldYield,
        yieldControl: scheduler.yieldControl,
      },
    });
  }

  #materializer(
    scaleFactors: ScaleFactors | undefined,
    pointer: PointV1,
  ): (element: InkElementV1) => InkElementV1 {
    if (this.#action.kind === "move") {
      return createElementTranslation(this.#translationAt(pointer));
    }
    if (this.#action.kind === "rotate") {
      return createElementRotation(this.#action.center, this.#rotationDeltaAt(pointer));
    }
    if (this.#action.kind === "scale") {
      const scale = this.#requiredScale();
      const uniform = this.#uniformScale;
      return (element) => scale.materializeOne(element, pointer, uniform, scaleFactors);
    }
    return () => this.#replaceActionTargetAt(pointer);
  }

  #replaceActionTargetAt(pointer: PointV1): InkElementV1 {
    const action = this.#action;
    if (!("elementId" in action)) {
      throw new Error("Expected a targeted handle action.");
    }
    return materializeTargetedHandle({
      action,
      candidate: action.kind === "linear-endpoint" ? this.#snapCandidate : null,
      element: selectedHandleTarget(this.#elements, action.elementId),
      pointer,
      snap: this.#currentSnap(),
    });
  }

  #requiredScale(): SelectionScaleGesture {
    if (this.#scale === undefined) {
      throw new Error("Expected a scale action.");
    }
    return this.#scale;
  }

  #updateSnapCandidate(): void {
    this.#snapCandidate = this.#snapLookup.update(
      this.#currentPointer,
      this.#snapCandidate,
      this.#currentSnap(),
      (candidate) => {
        if (this.#cancelled) {
          return;
        }
        this.#snapCandidate = candidate;
        this.#preview = this.#createPreview();
        this.#onPreviewReady?.(this.#preview);
      },
    );
  }

  #previewTransform(approximateScaleFrame = false): SelectionPreviewTransform | null {
    if (this.#action.kind === "move") {
      return { delta: this.#translationAt(this.#currentPointer), kind: "translate" };
    }
    if (this.#action.kind === "scale") {
      return this.#requiredScale().previewTransformAt(
        this.#currentPointer,
        this.#uniformScale,
        approximateScaleFrame,
      );
    }
    if (this.#action.kind === "rotate") {
      return {
        center: this.#action.center,
        degrees: this.#rotationDeltaAt(this.#currentPointer),
        kind: "rotate",
      };
    }
    return null;
  }

  #translationAt(pointer: PointV1): PointV1 {
    return { x: pointer.x - this.#startPointer.x, y: pointer.y - this.#startPointer.y };
  }

  #rotationDeltaAt(pointer: PointV1): number {
    return selectionRotationDelta(
      this.#action,
      this.#elements,
      this.#startPointer,
      pointer,
      this.#currentSnap(),
    );
  }

  #snapGuide(): SelectionSnapGuide | null {
    return selectionHandleSnapGuide(
      this.#action,
      this.#elements,
      this.#startPointer,
      this.#currentPointer,
      this.#snapCandidate,
      this.#currentSnap(),
    );
  }

  #currentSnap(): SelectionSnapPorts | undefined {
    const snap = this.#snap;
    if (snap === undefined) {
      return undefined;
    }
    const { features: _features, ...base } = snap;
    return this.#snapFeatures === undefined ? base : { ...base, features: this.#snapFeatures };
  }

  #hasChanged(): boolean {
    const { x, y } = this.#currentPointer;
    return x !== this.#startPointer.x || y !== this.#startPointer.y;
  }

  #requiresTimeSlicedCommit(): boolean {
    return (
      this.#requiresConnectionPreparation() ||
      this.#snapLookup.pending ||
      exceedsSynchronousReplacementWork(
        this.#elements,
        this.#planner,
        this.#replacementWorkOptions(),
      )
    );
  }

  #replacementWorkOptions(): ReplacementWorkOptions {
    if (this.#snapCandidate?.anchor.kind === "linear-endpoint") {
      return { hasLinearConnectionTarget: true };
    }
    if (this.#action.kind === "move") {
      return MOVE_REPLACEMENT_WORK;
    }
    return this.#action.kind === "table-header" || this.#action.kind === "table-column"
      ? TABLE_SEPARATOR_REPLACEMENT_WORK
      : DEFAULT_REPLACEMENT_WORK;
  }

  #preparationCancelled(scheduler: TransformSliceScheduler, generation: number): boolean {
    return (
      this.#cancelled || this.#generation !== generation || (scheduler.isCancelled?.() ?? false)
    );
  }

  #assertActive(): void {
    if (this.#cancelled) {
      throw new Error("A cancelled handle session cannot be used.");
    }
  }
}

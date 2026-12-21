import {
  PREVIEW_SNAPSHOT_PATH_LIMIT,
  type SelectionRunPlan,
  type SelectionRunPlanning,
  selectionRunPlanMemoryUsage,
} from "./selection-run-plan";
import {
  type PublishedSelectionTranslation,
  SelectionRunTranslation,
} from "./selection-run-translation";
import type { SceneDeltaEntry, SceneElementRecord } from "../types";
import {
  type SelectionFeedbackTransforms,
  selectionExceptionElements,
  selectionExceptionTransforms,
} from "./selection-feedback-transforms";
import { SelectionRunGroups, writeSelectionRunReadiness } from "./selection-run-groups";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { MountedSceneElement } from "../content/mounted-element";
import type { PreviewTransform } from "../reconciliation/scene-visibility-reconciler";
import type { ProgressivePreviewTransform } from "./progressive-preview-request";
import type { ScenePublicationBudget } from "../reconciliation/mount-slice";
import { SceneRunStrokeWidth } from "./selection-run-width";
import { SelectionRunFeedback } from "./selection-run-feedback";
import type { SelectionRunPorts } from "./selection-run-ports";
import { SelectionRunRebase } from "./selection-run-rebase";
import { SelectionRunTargets } from "./selection-run-targets";
import { SelectionRunTraces } from "./selection-run-traces";
import type { StoreOrderCursor } from "../../../domain/store/mutations/order-cursor";

/** Plans prepared physical cohorts through the existing scene admission. */
export class SceneSelectionRuns {
  readonly #feedback: SelectionRunFeedback;
  readonly groups: SelectionRunGroups;
  readonly #traces: SelectionRunTraces;
  readonly #width: SceneRunStrokeWidth;
  readonly #targets = new SelectionRunTargets();
  readonly #translation = new SelectionRunTranslation();
  #selection: ReadonlySet<string> | undefined;
  #requested: ReadonlySet<string> | undefined;
  #planning: SelectionRunPlanning | undefined;
  #plan: SelectionRunPlan | undefined;
  #version: StoreOrderCursor | undefined;
  #exceptions = new Set<string>();
  #cleaning = false;
  #ready = false;
  #fallback = false;
  #retire = false;
  #released = false;
  readonly #rebase = new SelectionRunRebase();
  public get transforms(): SelectionFeedbackTransforms {
    return this.#feedback.transforms;
  }
  public constructor(private readonly ports: SelectionRunPorts) {
    this.groups = new SelectionRunGroups({
      dom: ports.dom,
      instrumentation: ports.instrumentation,
      paint: (container, active) => this.#width.setActive(container, active),
    });
    this.#traces = new SelectionRunTraces({
      container: ports.dom.selectionTraceGroup,
      node: ports.trace,
      instrumentation: ports.instrumentation,
    });
    this.#width = new SceneRunStrokeWidth({
      svg: ports.dom.svg,
      instrumentation: ports.instrumentation,
      zoom: ports.zoom,
    });
    this.#feedback = new SelectionRunFeedback({
      ports,
      groups: this.groups,
      traces: this.#traces,
      width: this.#width,
      targets: this.#targets,
      selection: () => this.#selection,
      plan: () => this.#plan,
      exceptions: () => this.#exceptions,
      ready: () => this.#ready,
      sourceValid: () => this.sourceValid(),
      grouped: (id) => this.grouped(id),
      canRetain: () => !this.#retire && this.groups.ready,
      retaining: () => {
        this.#ready = false;
        this.#cleaning = false;
        writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
      },
      finished: (hasSkipped) => {
        this.#ready =
          !this.#retire && !hasSkipped && this.#requested === this.#selection && this.groups.ready;
        if (!this.#ready) {
          this.#cleaning = true;
        }
        this.#version = this.ports.store.beginOrder?.();
        this.#planning = undefined;
        writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
      },
      cleared: () => {
        if (this.#requested !== this.#selection) {
          this.restart();
        }
      },
    });
  }
  public get active(): boolean {
    return this.#feedback.active;
  }
  public get committing(): boolean {
    return this.#feedback.committing;
  }
  public get defersVisibility(): boolean {
    return this.#retire || (this.#cleaning && !this.active);
  }
  public get hasRetainableFeedback(): boolean {
    return this.#feedback.hasRetainableFeedback;
  }
  public stage(feedback: ProgressivePreviewTransform | undefined): void {
    return this.#feedback.stage(feedback);
  }
  public get pending(): boolean {
    return (
      this.#cleaning ||
      this.#planning?.done === false ||
      (this.#plan !== undefined && !this.#ready) ||
      this.#feedback.committing
    );
  }
  public has(id: string): boolean {
    return this.#plan?.members.has(id) === true;
  }
  public grouped(id: string): boolean {
    return this.has(id) && !this.#exceptions.has(id);
  }
  public invalidate(kind: "geometry" | "structure" = "structure"): void {
    if ((this.active || this.#feedback.committing) && kind === "structure") {
      this.#retire = true;
    }
    if (
      this.active ||
      this.#feedback.committing ||
      this.#cleaning ||
      (this.#plan === undefined && this.#planning === undefined && !this.#fallback)
    ) {
      return;
    }
    this.#ready = false;
    this.#rebase.clear();
    this.#fallback = false;
    this.#cleaning = true;
    writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
  }
  public geometryChanged(id: string, change: SceneDeltaEntry | undefined): void {
    if (
      this.#plan !== undefined &&
      (this.#ready || this.#rebase.active) &&
      !this.active &&
      !this.#feedback.committing &&
      !this.#cleaning &&
      this.#rebase.track(change, this.#plan.members.get(id), this.ports.mounted.get(id))
    ) {
      this.#ready = false;
      writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
      return;
    }
    this.invalidate("geometry");
  }
  public finishDelta(geometryOnly: boolean): void {
    if (!this.#rebase.active) {
      return;
    }
    if (!geometryOnly) {
      this.invalidate();
      return;
    }
    this.#version = this.ports.store.beginOrder?.();
    this.#planning = undefined;
    if (!this.#rebase.pending) {
      this.finishRebase();
    }
  }
  private finishRebase(): void {
    this.#rebase.clear();
    this.#ready = !this.#cleaning && this.groups.ready;
    writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
  }
  public mounted(entry: MountedSceneElement): void {
    if (!this.#selection?.has(entry.id) || this.#planning?.started === false) {
      return;
    }
    if (this.#plan && (this.active || this.committing || this.#translation.staged)) {
      // The new rank was a gap at preparation time. Keep it outside the physical groups.
      this.#exceptions.add(entry.id);
      this.#plan.entrants.add(entry);
    } else if (this.#selection.size > PREVIEW_SNAPSHOT_PATH_LIMIT) {
      this.invalidate("geometry");
    }
  }
  public unmounted(id: string): void {
    this.#feedback.unmounted(id);
    if (this.#plan?.entrants.remove(id)) {
      this.#exceptions.delete(id);
      return;
    }
    const entry = this.#plan?.members.get(id);
    if (entry === undefined) {
      if (this.#planning !== undefined && this.#selection?.has(id)) {
        this.invalidate("geometry");
      }
      return;
    }
    this.#width.release(entry);
    this.invalidate("geometry");
  }
  public setSelection(selection: ReadonlySet<string>): void {
    if (selection === this.#requested) {
      return;
    }
    this.#translation.clear();
    this.#requested = selection;
    this.#ready = false;
    this.#fallback = false;
    writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
    if (!this.#feedback.active) {
      this.restart();
    }
  }
  private restart(): void {
    this.#rebase.clear();
    this.#cleaning = this.#plan !== undefined;
    if (this.#cleaning) {
      return;
    }
    this.#selection = this.#requested;
    this.#planning = this.#translation.plan(this.#selection, this.ports);
    this.#plan = undefined;
    this.#version = undefined;
  }
  /** False only while eligible inactive cleanup still needs the shared slice. */
  public cleanupInactive(deadline: number, now: () => number): boolean {
    if (this.#feedback.committing || this.#feedback.active) {
      return true;
    }
    if (this.#retire && !this.#cleaning) {
      this.invalidate();
    }
    if (!this.#cleaning) {
      return true;
    }
    if (
      !this.groups.cleanup(deadline, now, (entry) => {
        this.#width.release(entry);
        this.#traces.releaseMember(entry);
      })
    ) {
      return false;
    }
    this.#traces.cleanup();
    this.#plan = undefined;
    this.#planning?.cancel();
    this.#planning = undefined;
    this.#cleaning = false;
    this.#exceptions.clear();
    this.#targets.discard();
    this.#feedback.cohortReleased();
    this.#retire = false;
    this.#rebase.clear();
    this.restart();
    return true;
  }
  public prepare(
    deadline: number,
    now: () => number,
    publication: ScenePublicationBudget,
  ): boolean {
    if (this.#feedback.committing || this.#feedback.active) {
      return this.pending;
    }
    if (!this.cleanupInactive(deadline, now)) {
      return true;
    }
    // Let incoming roots settle before walking ranks or moving them into physical groups.
    if (!this.#plan && !this.#translation.staged && this.ports.visibilityPending()) {
      return this.pending;
    }
    while (this.#planning !== undefined && !this.#planning.done && now() < deadline) {
      this.#planning.step();
    }
    if (this.#plan === undefined && this.#planning?.done) {
      const plan = this.#planning.result;
      if (plan === undefined) {
        this.#planning = undefined;
        this.#fallback = true;
        writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
        return false;
      }
      this.#plan = plan;
      this.#exceptions = new Set(plan.exceptions.map((entry) => entry.id));
      this.groups.begin(plan.groups);
    }
    const plan = this.#plan;
    if (plan === undefined) {
      return this.pending;
    }
    if (!this.sourceValid()) {
      this.invalidate();
      return true;
    }
    if (!this.#traces.prepare(deadline, now, publication)) {
      return true;
    }
    if (
      !this.groups.prepare(deadline, now, publication, (entry) => {
        const record = this.ports.store.get(entry.id);
        if (
          this.ports.mounted.get(entry.id) !== entry ||
          record?.geometryVersion !== entry.geometryVersion ||
          !this.#translation.accepts(entry)
        ) {
          this.#ready = false;
          this.#cleaning = true;
          writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
          return false;
        }
        this.#width.prepare(entry);
        this.#targets.prepare(entry, record);
        this.#traces.member(entry);
        return true;
      })
    ) {
      return true;
    }
    this.#ready = this.groups.ready;
    writeSelectionRunReadiness(this.ports.dom.svg, this.#ready, this.#fallback);
    return !this.#ready;
  }
  public prepareTranslation(
    request: PublishedSelectionTranslation,
    published: () => PublishedSelectionTranslation | undefined,
    deadline: number,
    now: () => number,
    publication: ScenePublicationBudget,
  ): boolean {
    if (!this.stageTranslation(request, published)) {
      return false;
    }
    this.prepare(deadline, now, publication);
    if (!this.#ready || !this.#feedback.canUse(request.feedback)) {
      return false;
    }
    this.#feedback.adoptTranslationBasis(published());
    return true;
  }
  public stageTranslation(
    request: PublishedSelectionTranslation,
    published: () => PublishedSelectionTranslation | undefined,
  ): boolean {
    const matches = this.#translation.stage(this.#requested, request, published);
    return !this.active && !this.committing && matches;
  }
  public canUse(feedback: ProgressivePreviewTransform | undefined): boolean {
    return this.#feedback.canUse(feedback);
  }
  private sourceValid(): boolean {
    return this.#version === undefined
      ? this.#planning?.valid() === true
      : !this.#version.advance().stale;
  }
  public ids(feedback: ProgressivePreviewTransform | undefined): readonly string[] | undefined {
    return this.#feedback.ids(feedback);
  }
  public snapshotIds(
    feedback: ProgressivePreviewTransform | undefined,
  ): readonly string[] | undefined {
    return this.#feedback.snapshotIds(feedback);
  }
  public exceptionIds(
    feedback: ProgressivePreviewTransform | undefined,
  ): readonly string[] | undefined {
    return this.canUse(feedback) ? this.#plan?.exceptionIds : undefined;
  }
  public publish(feedback: ProgressivePreviewTransform, version: number): boolean {
    return this.#feedback.publish(feedback, version);
  }
  public refreshZoom(): void {
    return this.#feedback.refreshZoom();
  }
  public capture(id: string, change: SceneDeltaEntry): void {
    return this.#feedback.capture(id, change);
  }
  public canonicalTarget(id: string): SceneElementRecord | undefined {
    return this.#feedback.canonicalTarget(id);
  }
  public basis(id: string, feedback: ProgressivePreviewTransform | undefined): void {
    return this.#feedback.basis(id, feedback);
  }
  public applyTransform(
    entry: MountedSceneElement,
    version: number,
    transform?: string | null,
    width: number | null = null,
    matrix?: ProgressivePreviewTransform["matrix"],
  ): boolean {
    return this.#feedback.applyTransform(entry, version, transform, width, matrix);
  }
  public update(entry: MountedSceneElement, record?: SceneElementRecord): boolean {
    const ready = this.#feedback.canonicalPublished(entry, record);
    const proof = this.#rebase.published(entry);
    if (proof !== "untracked") {
      if (proof === "invalid" || (!this.#exceptions.has(entry.id) && !this.groups.owns(entry))) {
        this.invalidate();
      } else if (record !== undefined && !this.#exceptions.has(entry.id)) {
        this.#targets.prepare(entry, record);
      }
      if (this.#rebase.active && !this.#rebase.pending) {
        this.finishRebase();
      }
    }
    if (this.groups.owns(entry)) {
      this.#width.prepare(entry);
    }
    return ready;
  }
  public bindTrace(entry: MountedSceneElement): void {
    return this.#feedback.bindTrace(entry);
  }
  public needsVisibleGeometry(entry: MountedSceneElement): boolean {
    return this.#feedback.needsVisibleGeometry(entry);
  }
  public canWriteVisibleGeometry(entry: MountedSceneElement): boolean {
    return this.#feedback.canWriteVisibleGeometry(entry);
  }
  public pendingPreview(id: string): PreviewTransform | undefined {
    return this.#feedback.pendingPreview(id);
  }
  public worldTransform(id: string): PreviewTransform | undefined {
    return this.#feedback.worldTransform(id);
  }
  public retainCommit(): boolean {
    return this.#feedback.retainCommit();
  }
  public exceptionTransforms(): ReadonlyMap<string, PreviewTransform> {
    return selectionExceptionTransforms(this.#exceptions, (id) =>
      this.#feedback.worldTransform(id),
    );
  }
  public exceptionElements(
    elements: ReadonlyMap<string, InkElementV1>,
  ): ReadonlyMap<string, InkElementV1> {
    return selectionExceptionElements(elements, this.#exceptions);
  }
  public normalize(
    deadline: number,
    now: () => number,
    write: (id: string, skipGeometry?: boolean) => boolean,
    admittedFirstStep = false,
  ): boolean {
    return this.#feedback.normalize(deadline, now, write, admittedFirstStep);
  }
  public clear(): void {
    this.#translation.clear();
    return this.#feedback.clear();
  }
  public memoryUsage(): number {
    if (this.#released) {
      return 0;
    }
    return (
      (this.#planning?.memoryUsage(this.#plan !== undefined) ??
        selectionRunPlanMemoryUsage(this.#plan, true)) +
      this.#exceptions.size * 40 +
      this.groups.memoryUsage() +
      this.#traces.memoryUsage() +
      this.#width.ownedMemoryEstimate() +
      this.#targets.memoryUsage() +
      this.#feedback.memoryUsage() +
      this.#rebase.memoryUsage()
    );
  }
  public release(): void {
    this.#released = true;
    this.#translation.clear();

    this.#planning?.cancel();
    this.groups.discard();
    this.#width.discard();
    this.#targets.discard();
    this.#feedback.release();

    this.#rebase.clear();
    this.#traces.release();
    this.#plan = undefined;
    this.#planning = undefined;

    this.#exceptions.clear();

    this.#cleaning = false;
    this.#ready = false;
  }
}

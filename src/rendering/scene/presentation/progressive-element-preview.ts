import {
  type CompletedPath,
  type PendingPath,
  type PreviewRequest,
  type ProgressivePreviewTransform,
  hasPendingPreviewSnapshots,
} from "./progressive-preview-request";
import { ProgressiveFeedbackTransformCache, writeFeedback } from "./progressive-feedback-transform";
import {
  elementBytes,
  storePreviewElement,
  storePreviewFeedback,
  storePreviewTransform,
} from "./preview-memory";
import {
  refreshPressureSnapshot,
  shouldRefreshPressureSnapshot,
} from "./progressive-pressure-snapshot";
import type { InkElementV1 } from "../../../domain/schema/public";
import { PATH_CACHE_MAX_BYTES } from "../constants";
import type { PreviewTransform } from "../reconciliation/scene-visibility-reconciler";
import { ProgressivePreviewCursor } from "./progressive-preview-cursor";
import { ProgressivePreviewMembership } from "./progressive-preview-membership";
import { ProgressivePreviewReplays } from "./progressive-preview-replays";

import type { SceneContentRenderer } from "../content-renderer";
import { immediatePreviewParts } from "../content/progressive-preview-path";
export type { ProgressivePreviewTransform } from "./progressive-preview-request";

/** Retains complete canonical snapshots while coalescing updates to a bounded selection. */
export class ProgressiveElementPreview {
  readonly #content: SceneContentRenderer;
  readonly #elements = new Map<string, InkElementV1>();
  readonly #replays: ProgressivePreviewReplays;
  readonly #versions = new Map<string, number>();
  readonly #feedbackIds = new Set<string>();
  readonly #transforms = new Map<string, PreviewTransform>();
  readonly #snapshotFeedback = new Map<string, ProgressivePreviewTransform>();
  readonly #renderedFeedback = new Map<string, ProgressivePreviewTransform>();
  readonly #membership = new ProgressivePreviewMembership();
  readonly #feedbackTransform = new ProgressiveFeedbackTransformCache();
  #elementBytes = 0;
  #feedbackBytes = 0;
  #transformBytes = 0;
  #zoom = 1;
  #sharedFeedback = false;
  #request: PreviewRequest | undefined;
  #appliedRequest: PreviewRequest | undefined;
  #pending: PendingPath | undefined;
  readonly #cursor = new ProgressivePreviewCursor();
  #immediateCursor = 0;
  #replacement: Generator<void> | undefined;

  public constructor(content: SceneContentRenderer, maximumBytes = PATH_CACHE_MAX_BYTES) {
    this.#content = content;
    this.#replays = new ProgressivePreviewReplays(maximumBytes);
  }

  public get values(): ReadonlyMap<string, InkElementV1> {
    return this.#elements;
  }

  public get transforms(): ReadonlyMap<string, PreviewTransform> {
    const shared = this.#content.selectionFeedbackTransforms;
    if (shared !== undefined && shared.size > 0) {
      return shared;
    }
    return this.#transforms;
  }

  public get pending(): boolean {
    return (
      this.#pending !== undefined ||
      this.#replacement !== undefined ||
      hasPendingPreviewSnapshots(
        this.#request,
        this.#versions,
        this.#cursor.remainingConnected,
        this.#replays.pending.size,
      )
    );
  }

  public memoryUsage(): number {
    let bytes = this.#replays.bytes + (this.#pending?.path.memoryUsage() ?? 0);
    bytes += (this.#request?.ids.length ?? 0) * 8 + (this.#request?.feedbackIds?.length ?? 0) * 8;
    bytes += (this.#versions.size + this.#replays.pending.size + this.#feedbackIds.size) * 40;
    bytes += this.#membership.bytes + this.#feedbackBytes + this.#transformBytes;
    if (this.#pending !== undefined) {
      bytes += elementBytes(this.#pending.element);
    }
    return bytes + this.#elementBytes + this.#feedbackTransform.memoryUsage();
  }

  public set(request: PreviewRequest): void {
    this.#feedbackTransform.clear();
    if (this.#request === undefined) {
      this.#sharedFeedback = this.#content.canUseSelectionFeedback?.(request.feedback);
    }
    if (this.#reuseConnected(request)) {
      return;
    }
    if (request.connected) {
      if (this.#pending !== undefined) {
        this.#versions.delete(this.#pending.element.id);
      }
      this.#pending?.path.cancel();
      this.#pending = undefined;
      this.#request = request;
      this.#cursor.remainingConnected = request.ids.length;
      this.#replacement = this.#replace(request);
    } else {
      this.#replacement = undefined;
      const replacement = this.#replace(request);
      while (!replacement.next().done) {
        // Drain the replacement synchronously before publishing the next preview.
      }
    }
  }

  *#replace(request: PreviewRequest): Generator<void> {
    yield* this.#membership.replace(request, this.#sharedFeedback);
    const retained = this.#membership.snapshots;
    for (const id of this.#feedbackIds) {
      if (!this.#membership.includes(id)) {
        this.#clearFeedback(id);
      }
      yield;
    }
    for (const id of this.#versions.keys()) {
      if (!retained.has(id)) {
        this.#versions.delete(id);
        this.#replays.pending.delete(id);
      }
      yield;
    }
    for (const id of this.#elements.keys()) {
      if (retained.has(id)) {
        yield;
        continue;
      }
      this.#content.clearElementPreview(id);
      this.#setElement(id, undefined);
      this.#replays.delete(id);
      this.#versions.delete(id);
      this.#setFeedback(this.#snapshotFeedback, id, undefined);
      this.#setFeedback(this.#renderedFeedback, id, undefined);
      yield;
    }
    if (this.#pending !== undefined && !retained.has(this.#pending.element.id)) {
      this.#pending.path.cancel();
      this.#pending = undefined;
    }
    if (!request.connected) {
      this.#request = request;
    }
    for (const id of request.ids) {
      const affine = request.affineElement?.(id);
      if (affine !== undefined) {
        this.#retainAffine(affine, request.version);
      }
      this.#content.promoteVisible(id);
      yield;
    }
  }

  #reuseConnected(request: PreviewRequest): boolean {
    if (!request.connected) {
      return false;
    }
    if (
      this.#request?.connected &&
      this.#request.ids === request.ids &&
      this.#request.version === request.version
    ) {
      return true;
    }
    this.#cursor.remainingConnected = 0;
    if (!this.#request?.connected || this.#request.ids !== request.ids) {
      return false;
    }
    this.#cursor.remainingConnected = request.ids.length;
    if (this.#pending !== undefined && !this.#pending.replay) {
      this.#cursor.retryPrevious();
    }
    this.#pending?.path.cancel();
    this.#pending = undefined;
    this.#request = request;
    return true;
  }

  public writeFeedback(zoom: number, deadline: number, now: () => number): void {
    const request = this.#request;
    if (request?.connected && request.feedback === undefined) {
      return;
    }
    if (request === undefined || (request === this.#appliedRequest && zoom === this.#zoom)) {
      return;
    }
    this.#zoom = zoom;
    const previous = this.#appliedRequest;
    this.#appliedRequest = request;
    if (
      this.#sharedFeedback &&
      request.feedback !== undefined &&
      this.#content.publishSelectionFeedback?.(request.feedback, request.version)
    ) {
      this.#cursor.noteSharedParent(request.feedback, previous);
      for (const id of request.ids) {
        if (now() < deadline && this.#writeImmediate(id, request)) {
          continue;
        }
        this.#applyFeedback(id);
      }
      this.#writeEntrants(this.#content.selectionFeedbackExceptionIds(request.feedback));
      return;
    }
    const start = this.#immediateCursor;
    const ids = request.feedbackIds ?? request.ids;
    const { snapshots } = this.#membership;
    for (let offset = 0; offset < ids.length; offset += 1) {
      const index = (start + offset) % ids.length;
      const id = ids[index]!;
      if (snapshots.has(id) && now() < deadline && this.#writeImmediate(id, request)) {
        this.#immediateCursor = index + 1;
      } else {
        this.#applyFeedback(id);
      }
    }
  }

  #writeEntrants(local: readonly string[] | undefined): void {
    for (const id of local ?? []) {
      if (!this.#membership.snapshots.has(id)) {
        this.#applyFeedback(id);
      }
    }
  }

  public write(deadline: number, now: () => number, admittedFirstStep = false): boolean {
    this.#cursor.beginPublication();
    // An admitted late call may start one bounded unit; further work shares the frame deadline.
    let stepped = false;
    while (true) {
      if ((stepped || !admittedFirstStep) && now() >= deadline) {
        return this.pending;
      }
      if (this.#advanceReplacement()) {
        stepped = true;
        continue;
      }
      const refreshed = this.#refreshPressureSnapshot();
      if (refreshed && now() >= deadline) {
        return this.pending;
      }
      const starting = refreshed || this.#pending === undefined;
      const pending = this.#pending ?? this.#startNext(deadline, now);
      if (pending === false) {
        return true;
      }
      if (pending === undefined) {
        return false;
      }
      this.#pending = pending;
      // Materialization itself can exhaust the budget before the next geometry unit.
      if (starting && now() >= deadline) {
        return true;
      }
      stepped = true;
      if (!pending.path.step(deadline, now)) {
        continue;
      }
      const published = this.#complete(
        {
          element: pending.element,
          feedback: pending.feedback,
          parts: pending.path.parts!,
        },
        pending.version,
      );
      this.#pending?.path.cancel();
      this.#pending = undefined;
      if (this.#cursor.publicationFull(pending, published)) {
        return this.pending;
      }
    }
  }

  #advanceReplacement(): boolean {
    if (this.#replacement === undefined) {
      return false;
    }
    if (this.#replacement.next().done) {
      this.#replacement = undefined;
    }
    return true;
  }

  public applyMounted(ids: readonly string[]): void {
    for (const id of ids) {
      this.#setFeedback(this.#renderedFeedback, id, undefined);
      if (this.#request?.affineElement?.(id) !== undefined) {
        this.#applyFeedback(id);
        continue;
      }
      const completed = this.#replays.get(id);
      if (completed !== undefined) {
        this.#apply(completed);
      } else {
        if (this.#request?.isImmediate?.(id) && this.#elements.has(id)) {
          const element = this.#elements.get(id)!;
          this.#complete(
            {
              element,
              feedback: this.#snapshotFeedback.get(id),
              parts: immediatePreviewParts(element),
            },
            this.#versions.get(id)!,
          );
          continue;
        }
        if (this.#elements.has(id)) {
          this.#replays.pending.add(id);
        }
        if (this.#membership.includes(id)) {
          this.#applyFeedback(id);
        }
      }
    }
  }

  public clear(): void {
    for (const id of this.#feedbackIds) {
      this.#clearFeedback(id);
    }
    for (const id of this.#elements.keys()) {
      this.#content.clearElementPreview(id);
    }
    this.#content.clearSelectionFeedback?.();
    this.release();
  }

  public release(): void {
    this.#feedbackTransform.clear();
    this.#replacement = undefined;
    this.#feedbackIds.clear();
    this.#transforms.clear();
    this.#snapshotFeedback.clear();
    this.#renderedFeedback.clear();
    this.#membership.clear();
    this.#sharedFeedback = false;
    this.#elementBytes = 0;
    this.#feedbackBytes = 0;
    this.#transformBytes = 0;
    this.#request = undefined;
    this.#appliedRequest = undefined;
    this.#pending?.path.cancel();
    this.#pending = undefined;
    this.#cursor.reset();
    this.#immediateCursor = 0;
    this.#elements.clear();
    this.#replays.clear();
    this.#versions.clear();
  }

  #retainAffine(element: InkElementV1, version: number): void {
    const { id } = element;
    if (this.#elements.has(id) && this.#elements.get(id) !== element) {
      this.#content.clearElementPreview(id);
      this.#replays.delete(id);
      this.#setFeedback(this.#snapshotFeedback, id, undefined);
      this.#setFeedback(this.#renderedFeedback, id, undefined);
    }
    if (this.#pending?.element.id === id) {
      this.#pending.path.cancel();
      this.#pending = undefined;
    }
    this.#replays.pending.delete(id);
    this.#setElement(id, element);
    this.#versions.set(id, version);
  }

  #writeImmediate(id: string, request: PreviewRequest): boolean {
    if (!request.isImmediate?.(id) || this.#versions.get(id) === request.version) {
      return false;
    }
    const element = request.materialize(id);
    this.#versions.set(id, request.version);
    if (element === undefined) {
      return false;
    }
    this.#replays.pending.delete(id);
    if (this.#pending?.element.id === id) {
      this.#pending.path.cancel();
      this.#pending = undefined;
    }
    this.#complete(
      {
        element,
        feedback: request.feedback,
        parts: immediatePreviewParts(element),
      },
      request.version,
    );
    return true;
  }

  #complete(completed: CompletedPath, version: number): boolean {
    const { id } = completed.element;
    this.#setElement(id, completed.element);
    this.#setFeedback(this.#snapshotFeedback, id, completed.feedback);
    this.#replays.retain(completed);
    this.#versions.set(id, version);
    return this.#apply(completed);
  }

  #refreshPressureSnapshot(): boolean {
    const pending = this.#pending;
    const request = this.#request;
    if (
      pending === undefined ||
      request === undefined ||
      !shouldRefreshPressureSnapshot(pending, request)
    ) {
      return false;
    }
    const refreshed = refreshPressureSnapshot(pending, request);
    this.#versions.set(pending.element.id, request.version);
    this.#pending = refreshed;
    return true;
  }

  #startNext(deadline: number, now: () => number): PendingPath | false | undefined {
    const request = this.#request;
    if (request === undefined) {
      return undefined;
    }
    return (
      this.#replays.next(this.#elements, this.#snapshotFeedback, this.#versions) ??
      this.#cursor.next(request, this.#versions, deadline, now)
    );
  }

  #apply(completed: CompletedPath): boolean {
    const { id } = completed.element;
    if (!this.#content.applyCanonicalElementPreview(completed.element, completed.parts)) {
      return false;
    }
    if (
      completed.element.kind === "text" &&
      this.#content.mountedText(id)?.element !== completed.element
    ) {
      return false;
    }
    this.#content.setSelectionFeedbackBasis?.(id, completed.feedback);
    this.#setFeedback(this.#renderedFeedback, id, completed.feedback);
    this.#applyFeedback(id);
    return true;
  }

  #applyFeedback(id: string): void {
    const feedback = this.#request?.feedback;
    if (feedback === undefined && !this.#feedbackIds.has(id)) {
      return;
    }
    const basis = this.#renderedFeedback.get(id);
    this.#content.setSelectionFeedbackBasis?.(id, basis);
    const preview = this.#feedbackTransform.resolve(this.#request, basis, this.#zoom);
    this.#feedbackIds.add(id);
    this.#setTransform(id, preview.transform === null ? undefined : preview);
    writeFeedback(this.#content, id, preview);
  }

  #clearFeedback(id: string): void {
    this.#content.setSelectionFeedbackBasis?.(id, undefined);
    this.#content.applyPreviewTransform(id, null, Number.MAX_SAFE_INTEGER, null);
    this.#feedbackIds.delete(id);
    this.#setTransform(id, undefined);
    this.#setFeedback(this.#renderedFeedback, id, undefined);
  }

  #setElement(id: string, element: InkElementV1 | undefined): void {
    this.#elementBytes += storePreviewElement(this.#elements, id, element);
  }

  #setFeedback(
    entries: Map<string, ProgressivePreviewTransform>,
    id: string,
    feedback: ProgressivePreviewTransform | undefined,
  ): void {
    this.#feedbackBytes += storePreviewFeedback(entries, id, feedback);
  }

  #setTransform(id: string, preview: PreviewTransform | undefined): void {
    this.#transformBytes += storePreviewTransform(this.#transforms, id, preview);
  }
}

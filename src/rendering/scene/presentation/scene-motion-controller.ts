import * as interpolation from "./motion-interpolation";
import type {
  CrossfadeMotion,
  GeometryMotionEntry,
  MotionEntry,
  PendingSuppression,
} from "./scene-motion-types";
import { FILE_SCHEMA_LIMITS, type InkElementV1 } from "../../../domain/schema/public";
import { MAX_MOTION_BYTES, MAX_MOTION_PATHS } from "../constants";
import type { MutableSceneInstrumentation, SceneStoreDelta } from "../types";
import { createCrossfadeMotion, crossfadeRetarget } from "./crossfade-visual";
import {
  createMotionVisual,
  removeMotionVisual,
  sceneMotionGeometryReader,
  writeMotionStyle,
  writeMotionVisual,
} from "./motion-visual";
import type { Bounds } from "../../../domain/geometry/primitives";
import type { SceneContentRenderer } from "../content-renderer";
import type { SceneDom } from "../scene-dom";
import { SceneOverlayMotion } from "./scene-overlay-motion";
import { TRANSITION_DURATIONS } from "../../motion/transitions";
import { firstPath } from "../content/mounted-element";
import { intersects } from "../visibility/visibility-bounds";
import { mix } from "motion";
export class SceneMotionController {
  readonly #content: SceneContentRenderer;
  readonly #dom: SceneDom;
  readonly #entries = new Map<number, MotionEntry>();
  #cacheBytes = 0;
  #cacheEntries = 0;
  #frameCursor: Iterator<MotionEntry> | undefined;
  readonly #entryByElementId = new Map<string, number>();
  readonly #instrumentation: MutableSceneInstrumentation;
  readonly #pendingEntrances = new Set<string>();
  #nextId = 0;
  #nextSuppressionToken = 0;
  #pendingSuppression: PendingSuppression | undefined;
  #lastFrameTime: number | undefined;
  #resourceConstrained = false;
  #reducedMotion: boolean;
  readonly #overlays: SceneOverlayMotion;
  public constructor(
    dom: SceneDom,
    content: SceneContentRenderer,
    instrumentation: MutableSceneInstrumentation,
    reducedMotion = false,
  ) {
    this.#dom = dom;
    this.#overlays = new SceneOverlayMotion(dom);
    this.#content = content;
    this.#instrumentation = instrumentation;
    this.#reducedMotion = reducedMotion;
  }
  public applyDelta(
    changes: SceneStoreDelta["affected"],
    immediateSuppressedIds?: readonly string[],
  ): number | undefined {
    const suppression = this.takeMatchingSuppression(changes);
    if (
      suppression !== undefined &&
      this.#entries.size === 0 &&
      this.#pendingEntrances.size === 0
    ) {
      return suppression.token;
    }
    const immediateSuppression =
      immediateSuppressedIds === undefined || immediateSuppressedIds.length === 0
        ? undefined
        : new Set(immediateSuppressedIds);
    const membershipChanged = changes.some(
      ({ before, after }) => before === null || after === null,
    );
    for (const change of changes) {
      this.applyChange(
        change,
        suppression !== undefined ||
          immediateSuppression?.has(change.id) === true ||
          (membershipChanged && change.domains.length === 1 && change.domains[0] === "order"),
      );
    }
    return suppression?.token;
  }
  public suppress(ids: readonly string[]): number {
    const uniqueIds = new Set(ids);
    if (uniqueIds.size > FILE_SCHEMA_LIMITS.elements) {
      throw new RangeError("A motion handoff cannot exceed the document element limit.");
    }
    const token = ++this.#nextSuppressionToken;
    this.#pendingSuppression = { ids: uniqueIds, token };
    return token;
  }
  public cancelSuppression(token: number): void {
    if (this.#pendingSuppression?.token === token) {
      this.#pendingSuppression = undefined;
    }
  }
  public expireSuppression(): void {
    this.#pendingSuppression = undefined;
  }
  public bindMountedEntrances(ids: readonly string[], frameTime: number): void {
    if (this.#reducedMotion || this.#resourceConstrained) {
      for (const id of ids) {
        this.#pendingEntrances.delete(id);
      }
      return;
    }
    for (const id of ids) {
      if (
        !this.#pendingEntrances.delete(id) ||
        !this.entranceVisible(this.#content.mountedBounds(id))
      ) {
        continue;
      }
      this.startEntrance([id], frameTime);
    }
  }
  public finishEntranceBatch(): void {
    this.#pendingEntrances.clear();
  }
  public duration(durationMs: number): number {
    return this.#reducedMotion ? 0 : durationMs;
  }
  public refreshInstrumentation(): void {
    this.refreshCacheSize();
  }
  public cacheMemoryUsage(): number {
    return this.#cacheBytes + this.#pendingEntrances.size * 48;
  }
  public setReducedMotion(reduced: boolean): void {
    if (reduced === this.#reducedMotion) {
      return;
    }
    this.#reducedMotion = reduced;
    if (reduced) {
      this.#pendingEntrances.clear();
      this.#pendingSuppression = undefined;
      this.finishAll(false);
    }
  }
  public setResourceConstrained(constrained: boolean): void {
    if (constrained === this.#resourceConstrained) {
      return;
    }
    this.#resourceConstrained = constrained;
    if (!constrained) {
      return;
    }
    this.#pendingEntrances.clear();
    const pending = Array.from(this.#entries.values());
    for (const entry of pending) {
      if (entry.kind === "entrance" || entry.kind === "exit" || entry.kind === "crossfade") {
        this.#instrumentation.motionEvictions +=
          entry.kind === "entrance" ? 0 : entry.visual.nodes.length;
        this.finishEntry(entry, false);
      }
    }
  }
  public applySelectionPath(
    path: string | null,
    handlePath: string | null,
    fill: "accent" | "none",
  ): void {
    this.#overlays.applySelectionPath(path, handlePath, fill, this.#reducedMotion);
  }
  public applySnapPath(path: string | null): void {
    this.#dom.snapMarkerPath.setAttribute("d", path ?? "");
    writeMotionStyle(this.#dom.snapMarkerPath, 1, 1);
  }
  public interruptForPointerDown(): void {
    this.#pendingSuppression = undefined;
    this.#pendingEntrances.clear();
    if (!this.hasPending()) {
      return;
    }
    this.#instrumentation.motionInterruptions += 1;
    this.finishAll(false);
  }
  public get pending(): boolean {
    return this.hasPending();
  }
  public write(frameTime: number, deadline: number, now: () => number, first = false): boolean {
    if (!this.hasPending()) {
      return false;
    }
    if (!first && now() >= deadline) {
      return true;
    }
    const effectiveTime =
      this.#lastFrameTime === undefined ? frameTime : Math.max(frameTime, this.#lastFrameTime);
    this.#lastFrameTime = effectiveTime;
    this.#instrumentation.motionFrames += 1;
    this.writeEntries(effectiveTime, deadline, now, first);
    const pending = this.hasPending();
    if (!pending) {
      this.#lastFrameTime = undefined;
    }
    return pending;
  }
  public writeSelectionFeedback(frameTime: number): void {
    this.#overlays.writeSelectionFeedback(frameTime);
  }
  private writeEntries(
    frameTime: number,
    deadline: number,
    now: () => number,
    first: boolean,
  ): void {
    this.#frameCursor ??= this.#entries.values();
    const entries = this.#entries.size;
    for (let count = 0; count < entries; count += 1) {
      if ((count > 0 || !first) && now() >= deadline) {
        return;
      }
      let next = this.#frameCursor.next();
      if (next.done === true && count === 0 && this.#entries.size > 0) {
        this.#frameCursor = this.#entries.values();
        next = this.#frameCursor.next();
      }
      if (next.done === true) {
        this.#frameCursor = undefined;
        return;
      }
      this.writeEntry(next.value, frameTime);
    }
  }
  public release(): void {
    this.finishAll(true);
    this.#pendingSuppression = undefined;
    this.#pendingEntrances.clear();
    this.#entryByElementId.clear();
  }
  private startEntrance(ids: readonly string[], frameTime: number): void {
    const visible = ids.filter((id) => this.#content.hasMounted(id));
    if (visible.length === 0) {
      return;
    }
    this.#content.setElementMotion(visible, 0, 0.96);
    this.add({ id: ++this.#nextId, ids: visible, kind: "entrance", startTime: frameTime });
    this.#instrumentation.motionEntrances += visible.length;
  }
  private startExit(elements: readonly InkElementV1[]): void {
    const visible = elements.filter(({ id }) => this.#content.hasMounted(id));
    const ids = visible.map(({ id }) => id);
    const visual = this.createVisual(visible);
    this.#content.setElementMotion(ids, 0);
    if (visual.nodes.length === 0) {
      return;
    }
    this.add({ id: ++this.#nextId, ids, kind: "exit", startTime: undefined, visual });
    this.#instrumentation.motionTombstones += visual.nodes.length;
  }
  private startGeometry(from: readonly InkElementV1[], to: readonly InkElementV1[]): void {
    const visibleFrom: InkElementV1[] = [];
    const visibleTo: InkElementV1[] = [];
    for (let index = 0; index < to.length; index += 1) {
      const target = to[index];
      const source = from[index];
      if (target === undefined || source === undefined || !this.#content.hasMounted(target.id)) {
        continue;
      }
      this.#content.applyElementPreview(source);
      visibleFrom.push(source);
      visibleTo.push(target);
    }
    if (visibleTo.length === 0) {
      return;
    }
    this.add({
      current: visibleFrom,
      from: visibleFrom,
      id: ++this.#nextId,
      ids: visibleTo.map(({ id }) => id),
      kind: "geometry",
      startTime: undefined,
      to: visibleTo,
    });
    this.#instrumentation.motionGeometryTransitions += visibleTo.length;
  }
  private startCrossfade(element: InkElementV1, previous?: CrossfadeMotion): void {
    const mounted = this.#content.mountedElement(element.id);
    const anchor = mounted === undefined ? undefined : firstPath(mounted);
    const next = createCrossfadeMotion(
      { id: ++this.#nextId, element, content: this.#content },
      (entry, retaining) =>
        mounted !== undefined && anchor?.parentNode === this.#dom.group(mounted.band)
          ? this.createVisual([entry], retaining, anchor)
          : undefined,
      previous,
    );
    if (next === undefined) {
      if (previous !== undefined) {
        this.finishEntry(previous, false);
      }
      return;
    }
    this.add(next, previous);
    this.#instrumentation.motionCrossfades +=
      next.visual.nodes.length - (previous?.visual.nodes.length ?? 0);
  }
  private writeEntry(entry: MotionEntry, frameTime: number): void {
    entry.startTime ??= frameTime;
    const raw = Math.min(1, (frameTime - entry.startTime) / TRANSITION_DURATIONS.fallback);
    const progress = interpolation.standardMotionProgress(raw);
    if (entry.kind === "entrance") {
      this.#content.setElementMotion(entry.ids, progress, mix(0.96, 1, progress));
    } else if (entry.kind === "exit") {
      writeMotionVisual(entry.visual, mix(1, 0, progress), mix(1, 0.96, progress));
    } else if (entry.kind === "geometry") {
      this.writeGeometry(entry, progress);
    } else {
      entry.progress = progress;
      this.#content.setElementMotion(entry.ids, progress);
      writeMotionVisual(entry.visual, mix(1, 0, progress), 1);
    }
    if (raw >= 1) {
      this.finishEntry(entry, false);
    }
  }
  private writeGeometry(entry: GeometryMotionEntry, progress: number): void {
    const current: InkElementV1[] = [];
    for (let index = 0; index < entry.to.length; index += 1) {
      const from = entry.from[index];
      const to = entry.to[index];
      if (from !== undefined && to !== undefined) {
        const element = interpolation.interpolateElement(from, to, progress);
        current.push(element);
        this.#content.applyElementPreview(element);
      }
    }
    entry.current = current;
  }
  private finishEntry(entry: MotionEntry, releasing: boolean): void {
    if (!this.#entries.delete(entry.id)) {
      return;
    }
    if (entry.kind === "exit" || entry.kind === "crossfade") {
      removeMotionVisual(entry.visual);
      this.#cacheEntries -= entry.visual.nodes.length;
      this.#cacheBytes -= entry.visual.bytes;
    }
    if (!releasing && entry.kind !== "exit") {
      this.#content.setElementMotion(entry.ids, null);
      if (entry.kind === "geometry") {
        for (const id of entry.ids) {
          this.#content.clearElementPreview(id);
        }
      }
    }
    for (const id of entry.ids) {
      if (this.#entryByElementId.get(id) === entry.id) {
        this.#entryByElementId.delete(id);
      }
    }
    this.refreshCacheSize();
  }

  private cancelId(id: string): InkElementV1 | undefined {
    const entryId = this.#entryByElementId.get(id);
    const entry = entryId === undefined ? undefined : this.#entries.get(entryId);
    if (entry === undefined) {
      return undefined;
    }
    const index = entry.ids.indexOf(id);
    const rendered = entry.kind === "geometry" ? entry.current[index] : undefined;
    this.finishEntry(entry, false);
    return rendered;
  }

  private createVisual(elements: readonly InkElementV1[], retaining = false, anchor?: SVGElement) {
    if (!retaining && this.#cacheEntries >= MAX_MOTION_PATHS) {
      this.evictOldestVisual();
    }
    const fragment = anchor?.ownerDocument.createDocumentFragment();
    const visual = createMotionVisual(
      this.#dom.ownerDocument,
      fragment ?? this.#dom.motionGroup,
      elements,
      MAX_MOTION_PATHS - this.#cacheEntries,
      MAX_MOTION_BYTES - this.#cacheBytes,
      sceneMotionGeometryReader(this.#dom, this.#content, this.#instrumentation),
    );
    if (fragment !== undefined) {
      anchor?.before(fragment);
    }
    return visual;
  }

  private evictOldestVisual(): void {
    for (const entry of this.#entries.values()) {
      if (entry.kind !== "exit" && entry.kind !== "crossfade") {
        continue;
      }
      this.#instrumentation.motionEvictions += entry.visual.nodes.length;
      this.finishEntry(entry, false);
      return;
    }
  }

  private finishAll(releasing: boolean): void {
    this.#frameCursor = undefined;
    for (const entry of this.#entries.values()) {
      this.finishEntry(entry, releasing);
    }
    this.#entryByElementId.clear();
    this.#overlays.finish();
    this.#lastFrameTime = undefined;
    this.refreshCacheSize();
  }

  private hasPending(): boolean {
    return this.#entries.size > 0 || this.#overlays.pending;
  }

  private add(entry: MotionEntry, replacing?: CrossfadeMotion): void {
    if (replacing !== undefined) {
      this.#entries.delete(replacing.id);
    }
    this.#entries.set(entry.id, entry);
    if (entry.kind === "exit" || entry.kind === "crossfade") {
      this.#cacheEntries += entry.visual.nodes.length - (replacing?.visual.nodes.length ?? 0);
      this.#cacheBytes += entry.visual.bytes - (replacing?.visual.bytes ?? 0);
      this.refreshCacheSize();
    }
    for (const id of entry.ids) {
      this.#entryByElementId.set(id, entry.id);
    }
  }
  private applyChange(change: SceneStoreDelta["affected"][number], suppressBatch: boolean): void {
    const { before } = change;
    const { after } = change;
    const current = this.#entries.get(this.#entryByElementId.get(change.id) ?? -1);
    const retarget = crossfadeRetarget(change, current, !this.motionDisabled(suppressBatch));
    if (retarget !== undefined) {
      this.startCrossfade(retarget.element, retarget.entry);
      return;
    }
    const rendered = this.cancelId(change.id);
    if (before != null && after === null) {
      this.#pendingEntrances.delete(change.id);
      this.#instrumentation.motionRemovalInvalidations += 1;
    }
    if (this.motionDisabled(suppressBatch)) {
      return;
    }
    if (before === null && after !== null && after !== undefined) {
      if (this.entranceVisible(change.afterBounds)) {
        this.#pendingEntrances.add(after.id);
      }
      return;
    }
    if (before != null && after === null) {
      this.startExit([before]);
      return;
    }
    if (before == null || after == null) {
      return;
    }
    if (interpolation.hasGeometryMotion(change)) {
      this.startGeometry([rendered ?? before], [after]);
    } else if (interpolation.hasPaintMotion(change)) {
      this.startCrossfade(before);
    }
  }
  private motionDisabled(suppressBatch: boolean): boolean {
    return this.#reducedMotion || this.#resourceConstrained || suppressBatch;
  }
  private entranceVisible(bounds: Bounds | null | undefined): boolean {
    const viewport = this.#content.motionViewport;
    return bounds == null || viewport === undefined || intersects(bounds, viewport);
  }

  private takeMatchingSuppression(
    changes: SceneStoreDelta["affected"],
  ): PendingSuppression | undefined {
    const pending = this.#pendingSuppression;
    if (pending === undefined) {
      return undefined;
    }
    for (const change of changes) {
      if (!pending.ids.has(change.id)) {
        continue;
      }
      this.#pendingSuppression = undefined;
      return pending;
    }
    return undefined;
  }

  private refreshCacheSize(): void {
    this.#instrumentation.motionCacheBytes = this.#cacheBytes;
    this.#instrumentation.motionCacheEntries = this.#cacheEntries;
  }
}

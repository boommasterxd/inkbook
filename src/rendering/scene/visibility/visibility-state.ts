import type { MutableSceneInstrumentation, SceneElementRecord, SceneStorePort } from "../types";
import { RENDER_BANDS, type RenderBand } from "../../../domain/commands/render-bands";
import type { VisibilityDelta, VisibilityQueryResult, VisibilityResult } from "./visibility-types";
import {
  compareVisibleRecords,
  createSceneBands,
  createVisibilityBands,
  mergeVisibleBand,
  publishCameraEdges,
  refreshVisibleRanks,
  retainedVisibleOrderStable,
  visibleBands,
} from "./visibility-order";
import {
  envelopesOverlap,
  expandingViewportTarget,
  reusableVisibilityEnvelope,
} from "./visibility-bounds";
import { growVisibilityCapacity, growVisibilityMarkers } from "./visibility-markers";
import type { Bounds } from "../../../domain/geometry/primitives";
import { VisibilityCandidates } from "./visibility-candidates";
import { VisibilityClassification } from "./visibility-classification";
import { VisibilityEdgeQuery } from "./visibility-edge-query";
import { VisibilityMembershipReuse } from "./visibility-membership";
export type { VisibilityDelta, VisibilityQueryResult, VisibilityResult } from "./visibility-types";

export class SceneVisibilityState {
  public readonly membershipReuse: VisibilityMembershipReuse;
  readonly #candidates: VisibilityCandidates;
  readonly #classification: VisibilityClassification;
  readonly #bands = createVisibilityBands();
  readonly #freeSlots: number[] = [];
  readonly #instrumentation: MutableSceneInstrumentation;
  readonly #slotById = new Map<string, number>();
  readonly #enteredIds: string[] = [];
  readonly #exitedIds: string[] = [];
  readonly #edges: VisibilityEdgeQuery;
  readonly #store: SceneStorePort;
  #hasCurrentVisibility = false;
  #currentInvalidated = true;
  #visibilityEnvelope: Bounds | undefined;
  #visibleBands = new Uint8Array(0);
  #visibleEpoch = 0;
  #visibleMarkers = new Uint32Array(0);
  #visibleRanks = new Float64Array(0);
  #retainedRanksStable = true;

  public constructor(store: SceneStorePort, instrumentation: MutableSceneInstrumentation) {
    this.#store = store;
    this.#instrumentation = instrumentation;
    this.#edges = new VisibilityEdgeQuery(store, instrumentation);
    this.#candidates = new VisibilityCandidates(store, instrumentation, (id) => this.slotFor(id));
    this.#classification = new VisibilityClassification(store, instrumentation);
    this.membershipReuse = new VisibilityMembershipReuse({
      bands: this.#bands,
      enter: (record) => this.markVisible(record),
      current: () => this.currentResult(),
      bounds: () => this.#visibilityEnvelope,
      ready: () => !this.#currentInvalidated && this.#candidates.complete,
      contains: (id) => this.contains(id),
      updateRank: (id, rank) => {
        const slot = this.#slotById.get(id);
        if (slot !== undefined) {
          this.#visibleRanks[slot] = rank;
        }
      },
    });
  }

  /** Fill an exposed gap before spending another frame classifying overscan. */
  public prioritizeViewport(target: Bounds, visible: Bounds, publishing: boolean): Bounds {
    const previous = this.#visibilityEnvelope;
    if (previous === undefined || !this.canQueryEdges(previous)) {
      return target;
    }
    return envelopesOverlap(previous, target)
      ? expandingViewportTarget(previous, target, visible, publishing)
      : visible;
  }

  public query(
    bounds: Bounds,
    retainedBounds: Bounds = bounds,
    allowEdge = true,
    deadline = Infinity,
    now: () => number = () => 0,
    forceRefresh = false,
  ): VisibilityQueryResult {
    const change = this.membershipReuse.advance(
      bounds,
      retainedBounds,
      deadline,
      now,
      allowEdge && !forceRefresh,
    );
    if (change === "pending") {
      return { changed: false, visibility: this.currentResult(), pending: true };
    }
    if (change !== undefined) {
      this.#currentInvalidated = false;
      if (change.exited.length + change.entered.length === 0) {
        return { changed: false, visibility: this.currentResult() };
      }
      return { changed: true, visibility: this.currentResult(), delta: change };
    }
    if (!forceRefresh && this.canReuseCurrent(bounds, retainedBounds)) {
      this.#edges.release();
      this.#classification.release();
      this.#candidates.cancelPending();
      this.#instrumentation.visibilityHysteresisHits += 1;
      return { changed: false, visibility: this.currentResult() };
    }
    this.membershipReuse.invalidate();
    if (allowEdge && this.canQueryEdges(bounds)) {
      this.#classification.release();
      this.#candidates.cancelPending();
      return this.queryEdges(bounds, deadline, now);
    }
    this.#edges.release();
    return this.queryFull(bounds, deadline, now);
  }
  public resortCurrent(): VisibilityResult {
    this.membershipReuse.invalidate();
    for (const band of RENDER_BANDS) {
      const { ids, count } = this.#bands[band];
      if (!refreshVisibleRanks(ids, count, band, this.#store, this.#slotById, this.#visibleRanks)) {
        continue;
      }
      const sorted = ids.slice(0, count);
      sorted.sort((left, right) => this.compare(left, right, band));
      this.#bands[band].ids = sorted;
    }
    this.membershipReuse.ranksFresh();
    return this.currentResult();
  }
  public beginMembership(change?: SceneElementRecord | string): boolean {
    if (!this.membershipReuse.begin(change)) {
      return false;
    }
    if (typeof change === "object") {
      this.#candidates.invalidateForChanges(null, change.bounds, change.id);
    }
    this.#currentInvalidated = true;
    return true;
  }
  public releaseId(id: string): void {
    const slot = this.#slotById.get(id);
    if (slot === undefined) {
      return;
    }
    this.#slotById.delete(id);
    this.#candidates.releaseSlot(slot);
    this.#visibleMarkers[slot] = 0;
    this.#visibleBands[slot] = 0;
    this.#visibleRanks[slot] = 0;
    this.#freeSlots.push(slot);
  }
  public contains(id: string): boolean {
    const slot = this.#slotById.get(id);
    return (
      this.#hasCurrentVisibility &&
      slot !== undefined &&
      this.#visibleMarkers[slot] === this.#visibleEpoch
    );
  }
  public queryMemoryUsage(): number {
    return (
      this.#candidates.memoryUsage() +
      this.#edges.memoryUsage() +
      this.#classification.memoryUsage() +
      this.membershipReuse.memoryUsage()
    );
  }

  public invalidateCandidates(): void {
    this.membershipReuse.invalidate();
    this.#candidates.invalidate();
    this.#classification.release();
  }

  public invalidateStagedOrder(): void {
    this.membershipReuse.invalidate();
    this.#classification.release();
    this.#edges.release();
  }

  public invalidateForChanges(
    before: Bounds | null | undefined,
    after: Bounds | null | undefined,
    id?: string,
  ): void;
  public invalidateForChanges(): void;
  public invalidateForChanges(before?: Bounds | null, after?: Bounds | null, id?: string): void {
    this.membershipReuse.invalidate();
    this.#currentInvalidated = true;
    this.#edges.release();
    this.#classification.release();
    this.#candidates.invalidateForChanges(before, after, id);
  }

  public release(): void {
    this.membershipReuse.invalidate();
    this.#candidates.release();
    this.#classification.release();
    for (const state of Object.values(this.#bands)) {
      state.ids = [];
      state.records.length = 0;
      state.count = state.capacity = 0;
      state.entrants.length = 0;
    }
    this.#enteredIds.length = 0;
    this.#exitedIds.length = 0;
    this.#edges.release();
    this.#freeSlots.length = 0;
    this.#slotById.clear();
    this.#visibleMarkers = new Uint32Array(0);
    this.#visibleBands = new Uint8Array(0);
    this.#visibleRanks = new Float64Array(0);
    this.#visibleEpoch = 0;
    this.#visibilityEnvelope = undefined;
    this.#hasCurrentVisibility = false;
    this.#currentInvalidated = true;
  }

  private beginVisibleQuery(): number | undefined {
    this.discardNextVisibility();
    this.#retainedRanksStable = true;
    if (this.#visibleEpoch === 0xffff_ffff) {
      this.#visibleMarkers.fill(0);
      this.#visibleEpoch = 1;
      return undefined;
    }
    const previousEpoch = this.#visibleEpoch;
    this.#visibleEpoch += 1;
    return this.#hasCurrentVisibility ? previousEpoch : undefined;
  }

  private currentResult(): VisibilityResult {
    return visibleBands(this.#bands);
  }

  private canQueryEdges(bounds: Bounds): boolean {
    return (
      this.#hasCurrentVisibility &&
      !this.membershipReuse.ranksDirty &&
      !this.#currentInvalidated &&
      this.#visibilityEnvelope !== undefined &&
      envelopesOverlap(this.#visibilityEnvelope, bounds)
    );
  }

  private queryEdges(bounds: Bounds, deadline: number, now: () => number): VisibilityQueryResult {
    const changes = this.#edges.collect(this.#visibilityEnvelope!, bounds, deadline, now);
    if (changes === "pending" || now() >= deadline) {
      return { changed: false, visibility: this.currentResult(), pending: true };
    }
    this.#visibilityEnvelope = bounds;
    if (changes.entered.length + changes.exited.length === 0) {
      this.#edges.release();
      return { changed: false, visibility: this.currentResult() };
    }
    const edges = createSceneBands<{ id: string; rank: number }[]>(() => []);
    for (const id of changes.exited) {
      const slot = this.#slotById.get(id);
      if (slot !== undefined) {
        const band = RENDER_BANDS[this.#visibleBands[slot]! - 1]!;
        edges[band].push({ id, rank: this.#visibleRanks[slot]! });
        this.#visibleMarkers[slot] = 0;
      }
    }
    for (const record of changes.entered) {
      this.markVisible(record);
      edges[record.band].push(record);
    }
    this.#enteredIds.length = 0;
    this.#exitedIds.length = 0;
    const delta = { entered: this.#enteredIds, exited: this.#exitedIds };
    for (const band of RENDER_BANDS) {
      publishCameraEdges(this.#bands[band], edges[band], (id) => this.rank(id, band), delta);
    }
    this.#edges.release();
    return { changed: true, visibility: this.currentResult(), delta };
  }

  private markVisible(record: SceneElementRecord): void {
    const slot = this.slotFor(record.id);
    this.#visibleMarkers[slot] = this.#visibleEpoch;
    this.#visibleBands[slot] = RENDER_BANDS.indexOf(record.band) + 1;
    this.#visibleRanks[slot] = record.rank;
  }

  private queryFull(bounds: Bounds, deadline: number, now: () => number): VisibilityQueryResult {
    if (!this.#candidates.refresh(bounds, deadline, now)) {
      return { changed: false, visibility: this.currentResult(), pending: true };
    }
    if (!this.#classification.collect(bounds, this.#candidates, deadline, now)) {
      return { changed: false, visibility: this.currentResult(), pending: true };
    }
    // Marker/order adoption stays synchronous so a partially adopted epoch is never observable.
    if (now() >= deadline) {
      return { changed: false, visibility: this.currentResult(), pending: true };
    }
    const previousEpoch = this.beginVisibleQuery();
    const membershipUnchanged = this.classifyCandidates(previousEpoch);
    this.#classification.release();
    this.#visibilityEnvelope = bounds;
    this.#currentInvalidated = false;
    this.membershipReuse.ranksFresh();
    if (membershipUnchanged) {
      this.discardNextVisibility();
      this.#instrumentation.visibilitySortSkips += 1;
      return { changed: false, visibility: this.currentResult() };
    }
    const delta = this.publishNextVisibility();
    return { changed: true, visibility: this.currentResult(), ...(delta ? { delta } : {}) };
  }

  private classifyCandidates(previousEpoch: number | undefined): boolean {
    let unchanged = previousEpoch !== undefined;
    let retainedRanksUnchanged = true;
    for (const record of this.#classification.records) {
      const { id } = record;
      const slot = this.#slotById.get(id);
      if (slot === undefined) {
        continue;
      }
      const bandCode = RENDER_BANDS.indexOf(record.band) + 1;
      const retained =
        previousEpoch !== undefined &&
        this.#visibleMarkers[slot] === previousEpoch &&
        this.#visibleBands[slot] === bandCode;
      const { rank } = record;
      if (retained && this.#visibleRanks[slot] !== rank) {
        retainedRanksUnchanged = false;
      }
      if (!retained) {
        this.#bands[record.band].entrants.push(record);
      }
      if (previousEpoch === undefined || !retained) {
        unchanged = false;
      }
      this.#visibleMarkers[slot] = this.#visibleEpoch;
      this.#visibleBands[slot] = bandCode;
      this.#visibleRanks[slot] = rank;
      this.pushNextBand(record);
    }
    // Geometry and camera changes preserve the published order when retained ranks are identical.
    this.#retainedRanksStable = retainedRanksUnchanged || this.retainedOrderStable();
    return (
      this.#retainedRanksStable &&
      unchanged &&
      RENDER_BANDS.every((band) => this.#bands[band].records.length === this.#bands[band].count)
    );
  }

  private retainedOrderStable(): boolean {
    return RENDER_BANDS.every((band) =>
      retainedVisibleOrderStable(this.#bands[band].ids, this.#bands[band].count, (id) =>
        this.visibleRank(id, band),
      ),
    );
  }

  private pushNextBand(record: SceneElementRecord): void {
    const state = this.#bands[record.band];
    state.capacity = growVisibilityCapacity(
      state.records.length + 1,
      state.capacity,
      this.#instrumentation,
    );
    state.records.push(record);
  }

  private publishNextVisibility(): VisibilityDelta | undefined {
    this.#enteredIds.length = 0;
    this.#exitedIds.length = 0;
    const deltaEligible = this.#hasCurrentVisibility && this.#retainedRanksStable;
    // Only the new ID array escapes. Staged records can be cleared immediately.
    for (const band of RENDER_BANDS) {
      const state = this.#bands[band];
      if (deltaEligible) {
        state.ids = mergeVisibleBand(state, (id) => this.visibleRank(id, band), this.#exitedIds);
        for (const { id } of state.entrants) {
          this.#enteredIds.push(id);
        }
      } else {
        state.records.sort(compareVisibleRecords);
        state.ids = state.records.map(({ id }) => id);
      }
      state.count = state.ids.length;
    }
    this.#hasCurrentVisibility = true;
    this.discardNextVisibility();
    return deltaEligible ? { entered: this.#enteredIds, exited: this.#exitedIds } : undefined;
  }

  private discardNextVisibility(): void {
    for (const state of Object.values(this.#bands)) {
      state.records.length = 0;
      state.entrants.length = 0;
    }
  }

  private canReuseCurrent(bounds: Bounds, retainedBounds: Bounds): boolean {
    const previous = this.#visibilityEnvelope;
    return (
      this.#hasCurrentVisibility &&
      !this.#currentInvalidated &&
      previous !== undefined &&
      reusableVisibilityEnvelope(previous, bounds, retainedBounds)
    );
  }

  private visibleRank(id: string, band: RenderBand): number | undefined {
    const slot = this.#slotById.get(id);
    return slot !== undefined &&
      this.#visibleMarkers[slot] === this.#visibleEpoch &&
      this.#visibleBands[slot] === RENDER_BANDS.indexOf(band) + 1
      ? this.#visibleRanks[slot]
      : undefined;
  }

  private compare(left: string | undefined, right: string | undefined, band: RenderBand): number {
    if (left === undefined) {
      return right === undefined ? 0 : 1;
    }
    if (right === undefined) {
      return -1;
    }
    const rankDifference = this.rank(left, band) - this.rank(right, band);
    return rankDifference === 0 ? left.localeCompare(right) : rankDifference;
  }

  private rank(id: string, band: RenderBand): number {
    const slot = this.#slotById.get(id);
    if (slot === undefined) {
      return Number.MAX_SAFE_INTEGER;
    }
    const bandCode = RENDER_BANDS.indexOf(band) + 1;
    return this.#visibleBands[slot] === bandCode
      ? this.#visibleRanks[slot]!
      : Number.MAX_SAFE_INTEGER;
  }

  private slotFor(id: string): number {
    const existing = this.#slotById.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const slot = this.#freeSlots.pop() ?? this.#slotById.size;
    this.#slotById.set(id, slot);
    if (slot >= this.#visibleMarkers.length) {
      this.growMarkers(slot + 1);
    }
    return slot;
  }

  private growMarkers(required: number): void {
    const grown = growVisibilityMarkers(
      required,
      {
        visible: this.#visibleMarkers,
        bands: this.#visibleBands,
        ranks: this.#visibleRanks,
      },
      this.#instrumentation,
    );
    this.#candidates.ensureMarkerCapacity(grown.visible.length);
    this.#visibleMarkers = grown.visible;
    this.#visibleBands = grown.bands;
    this.#visibleRanks = grown.ranks;
  }
}

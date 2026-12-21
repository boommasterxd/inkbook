import { type Bounds, unionBounds } from "../../../domain/geometry/primitives";
import type { MutableSceneInstrumentation, SceneElementRecord, SceneStorePort } from "../types";
import {
  ProjectedViewportBounds,
  cellRange,
  envelopeFringes,
  envelopesOverlap,
  inclusiveCellQuery,
  intersects,
  sameBounds,
} from "./visibility-bounds";
import { SpatialQueryBuffer } from "../../../domain/spatial/query-cursor";

interface EdgeChanges {
  readonly entered: readonly SceneElementRecord[];
  readonly exited: readonly string[];
}

export type EdgeProgress = EdgeChanges | "pending";

interface ClassificationLimits {
  readonly minXLower: number;
  readonly minXUpper: number;
  readonly minYLower: number;
  readonly minYUpper: number;
  readonly maxXLower: number;
  readonly maxXUpper: number;
  readonly maxYLower: number;
  readonly maxYUpper: number;
}

interface ClassificationProof extends ClassificationLimits {
  readonly index: number;
  readonly entered: number;
  readonly exited: number;
}

const EMPTY_LIMITS: ClassificationLimits = Object.freeze({
  minXLower: -Infinity,
  minXUpper: Infinity,
  minYLower: -Infinity,
  minYUpper: Infinity,
  maxXLower: -Infinity,
  maxXUpper: Infinity,
  maxYLower: -Infinity,
  maxYUpper: Infinity,
});

/** Reuses one deduplicated fringe buffer across overlapping camera movements. */
export class VisibilityEdgeQuery {
  readonly #visit = new SpatialQueryBuffer<string>();
  readonly #ids: string[] = [];
  readonly #sources: (SceneElementRecord | Bounds | undefined)[] = [];
  readonly #seen = new Set<string>();
  readonly #entered: SceneElementRecord[] = [];
  readonly #exited: string[] = [];
  readonly #fringes: Bounds[] = [];
  readonly #proofs: ClassificationProof[] = [];
  #queryCursor = 0;
  #exactFringes = 0;
  #cursor = 0;
  #classified = 0;
  #reusableCells = false;
  #unstableStart = 0;
  #current: Bounds | undefined;
  #previous: Bounds | undefined;
  #spatialCursor: ReturnType<NonNullable<SceneStorePort["beginQuery"]>> | undefined;

  public constructor(
    private readonly store: SceneStorePort,
    private readonly instrumentation: MutableSceneInstrumentation,
  ) {}

  public collect(
    previous: Bounds,
    current: Bounds,
    deadline: number,
    now: () => number,
  ): EdgeProgress {
    this.retarget(previous, current);
    if (!this.acquireFringes(deadline, now)) {
      return "pending";
    }
    while (this.#cursor < this.#ids.length) {
      if (now() >= deadline) {
        return "pending";
      }
      const id = this.#ids[this.#cursor++]!;
      this.instrumentation.visibilityCandidateVisits += 1;
      this.#sources.push(
        this.store.getGeometry === undefined
          ? this.store.get(id)
          : this.store.getGeometry(id)?.bounds,
      );
      this.#unstableStart = this.#sources.length;
      if (this.#classified === this.#cursor - 1) {
        this.classifyCurrent(previous, current);
      }
    }
    while (this.#classified < this.#ids.length) {
      if (now() >= deadline) {
        return "pending";
      }
      this.classifyCurrent(previous, current);
    }
    return { entered: this.#entered, exited: this.#exited };
  }

  private acquireFringes(deadline: number, now: () => number): boolean {
    const admitted = () => now() < deadline;
    const visit = this.#reusableCells ? this.#acquireCell : this.#classifyExact;
    const sink = {
      add: (id: string): void => {
        const count = this.#seen.size;
        if (this.#seen.add(id).size !== count) {
          this.#ids.push(id);
        }
      },
    };
    while (this.#queryCursor < this.#fringes.length) {
      if (now() >= deadline) {
        return false;
      }
      if (this.store.beginQuery === undefined) {
        this.store.query(this.#fringes[this.#queryCursor++]!, sink);
        this.instrumentation.spatialQueries += 1;
        continue;
      }
      if (this.#spatialCursor === undefined) {
        const fringe = this.#fringes[this.#queryCursor]!;
        this.#spatialCursor = this.store.beginQuery(
          this.#queryCursor < this.#exactFringes ? fringe : inclusiveCellQuery(fringe),
        );
        this.instrumentation.spatialQueries += 1;
      }
      // One indexed visit is indivisible; the owning frame deadline admits all further work.
      const step =
        this.#spatialCursor.visitWhile?.(admitted, this.#visit, visit) ??
        this.#spatialCursor.advance(1, this.#visit, visit);
      if (step.stale) {
        this.release();
        return false;
      }
      for (const id of step.ids) {
        sink.add(id);
      }
      if (step.done) {
        this.#spatialCursor = undefined;
        this.#queryCursor += 1;
      }
    }
    return true;
  }

  /** Reuse the index's immutable bounds while visiting a scroll strip. If a
   * retarget invalidated a prefix, leave classification in acquisition order. */
  readonly #acquireCell = (id: string, bounds: Bounds): void => {
    const count = this.#seen.size;
    if (this.#seen.add(id).size === count) {
      return;
    }
    this.#ids.push(id);
    if (this.#cursor !== this.#ids.length - 1) {
      return;
    }
    this.instrumentation.visibilityCandidateVisits += 1;
    this.#sources.push(bounds);
    this.#unstableStart = this.#sources.length;
    this.#cursor += 1;
    if (this.#classified === this.#cursor - 1) {
      this.classifyCurrent(this.#previous!, this.#current!);
    }
  };

  /** Zoom strips are never retargeted. Consume the index bounds before leaving the visit. */
  readonly #classifyExact = (id: string, bounds: Bounds): void => {
    this.instrumentation.visibilityCandidateVisits += 1;
    const entered = intersects(this.#current!, bounds);
    if (entered === intersects(this.#previous!, bounds) || this.#seen.has(id)) {
      return;
    }
    this.#seen.add(id);
    if (!entered) {
      this.#exited.push(id);
      return;
    }
    const record = this.store.get(id);
    if (record !== undefined) {
      this.#entered.push(record);
    }
  };

  private classifyCurrent(previous: Bounds, current: Bounds): void {
    const index = this.#classified++;
    const id = this.#ids[index]!;
    const source = this.#sources[index];
    const bounds = source !== undefined && "bounds" in source ? source.bounds : source;
    if (bounds === undefined) {
      return;
    }
    if (this.#reusableCells) {
      const last = this.#proofs[this.#proofs.length - 1] ?? EMPTY_LIMITS;
      const limits = tighterLimits(last, current, bounds);
      if (limits !== undefined) {
        // Keep only changes to the prefix constraints. On a retarget the first
        // failing constraint identifies the exact point to resume classification.
        this.#proofs.push({
          ...limits,
          index,
          entered: this.#entered.length,
          exited: this.#exited.length,
        });
      }
    }
    // Edge queries require a complete, unmodified published envelope. Its
    // membership therefore follows directly from the same immutable bounds.
    const visible = intersects(current, bounds);
    if (visible !== intersects(previous, bounds)) {
      if (visible) {
        const record = source !== undefined && "bounds" in source ? source : this.store.get(id);
        if (record !== undefined) {
          this.#sources[index] = record;
          this.#entered.push(record);
        }
      } else {
        this.#exited.push(id);
      }
    }
  }

  private retarget(previous: Bounds, current: Bounds): void {
    if (sameTarget(this.#current, current) && sameTarget(this.#previous, previous)) {
      return;
    }
    const reusableCells =
      this.store.beginQuery !== undefined && ProjectedViewportBounds.sameExtent(previous, current);
    const compatible =
      reusableCells &&
      sameTarget(this.#previous, previous) &&
      this.#current !== undefined &&
      ProjectedViewportBounds.sameExtent(this.#current, current) &&
      envelopesOverlap(previous, current);
    if (!compatible) {
      this.release();
    } else {
      this.retainClassification(current);
    }
    this.#reusableCells = reusableCells;
    this.#previous = previous;
    this.#current = current;
    for (const fringe of [
      ...envelopeFringes(previous, current),
      ...envelopeFringes(current, previous),
    ]) {
      // Start with exact strips. Only an interrupted translation needs to
      // extend coverage by whole cells, keeping repeated retargets bounded.
      this.addUncovered(compatible ? cellRange(fringe).bounds : fringe);
    }
    if (!compatible) {
      this.#exactFringes = this.#fringes.length;
    }
  }

  private retainClassification(current: Bounds): void {
    let valid = 0;
    let upper = this.#proofs.length;
    while (valid < upper) {
      const middle = Math.ceil((valid + upper) / 2);
      if (proofAccepts(this.#proofs[middle - 1]!, current)) {
        valid = middle;
      } else {
        upper = middle - 1;
      }
    }
    if (valid === this.#proofs.length) {
      return;
    }
    const proof = this.#proofs[valid]!;
    this.#entered.length = proof.entered;
    this.#exited.length = proof.exited;
    this.#proofs.length = valid;
    const { index } = proof;
    this.#classified = index;
    // Each newly unstable candidate joins the tail; known unstable candidates stay there.
    if (index >= this.#unstableStart) {
      return;
    }
    const tail = --this.#unstableStart;
    [this.#sources[index], this.#sources[tail]] = [this.#sources[tail], this.#sources[index]];
    [this.#ids[index], this.#ids[tail]] = [this.#ids[tail]!, this.#ids[index]!];
  }

  private addUncovered(bounds: Bounds): void {
    let uncovered = [bounds];
    for (const covered of this.#fringes) {
      uncovered = uncovered
        .flatMap((region) =>
          intersects(region, covered) ? envelopeFringes(region, covered) : [region],
        )
        .filter((region) => region.minX < region.maxX && region.minY < region.maxY);
      if (uncovered.length === 0) {
        return;
      }
    }
    for (const region of uncovered) {
      this.addRegion(region);
    }
  }

  private addRegion(bounds: Bounds): void {
    const firstPending = Math.max(
      this.#exactFringes,
      this.#queryCursor + (this.#spatialCursor === undefined ? 0 : 1),
    );
    for (let index = firstPending; index < this.#fringes.length; index += 1) {
      const pending = this.#fringes[index]!;
      if (this.store.beginQuery === undefined || !canMergeRegions(pending, bounds)) {
        continue;
      }
      bounds = unionBounds(pending, bounds);
      this.#fringes.splice(index, 1);
      index = firstPending - 1;
    }
    this.#fringes.push(bounds);
  }

  public release(): void {
    this.#spatialCursor?.cancel();
    this.#spatialCursor = undefined;
    this.#ids.length = 0;
    this.#sources.length = 0;
    this.#seen.clear();
    this.#entered.length = 0;
    this.#exited.length = 0;
    this.#fringes.length = 0;
    this.#proofs.length = 0;
    this.#queryCursor = 0;
    this.#exactFringes = 0;
    this.#cursor = 0;
    this.#classified = 0;
    this.#unstableStart = 0;
    this.#current = undefined;
    this.#previous = undefined;
  }

  public get pending(): boolean {
    return (
      this.#current !== undefined &&
      (this.#queryCursor < this.#fringes.length ||
        this.#cursor < this.#ids.length ||
        this.#classified < this.#ids.length)
    );
  }

  public memoryUsage(): number {
    return (
      this.#ids.length * 16 +
      this.#sources.length * 8 +
      this.#fringes.length * 32 +
      this.#proofs.length * 104 +
      this.#seen.size * 32 +
      this.#entered.length * 8 +
      this.#exited.length * 16 +
      (this.#spatialCursor?.memoryUsage?.() ?? 0)
    );
  }
}

function sameTarget(left: Bounds | undefined, right: Bounds): boolean {
  return (
    left === right ||
    (left !== undefined &&
      sameBounds(left, right) &&
      ProjectedViewportBounds.sameExtent(left, right))
  );
}

function canMergeRegions(left: Bounds, right: Bounds): boolean {
  return (
    intersects(left, right) &&
    ((left.minX === right.minX && left.maxX === right.maxX) ||
      (left.minY === right.minY && left.maxY === right.maxY))
  );
}

function proofAccepts(proof: ClassificationProof, bounds: Bounds): boolean {
  return (
    bounds.minX > proof.minXLower &&
    bounds.minX <= proof.minXUpper &&
    bounds.minY > proof.minYLower &&
    bounds.minY <= proof.minYUpper &&
    bounds.maxX >= proof.maxXLower &&
    bounds.maxX < proof.maxXUpper &&
    bounds.maxY >= proof.maxYLower &&
    bounds.maxY < proof.maxYUpper
  );
}

/** Nested prefix constraints prove previous classifications without visiting those records. */
function tighterLimits(
  previous: ClassificationLimits,
  current: Bounds,
  bounds: Bounds,
): ClassificationLimits | undefined {
  if (current.maxX < bounds.minX) {
    return bounds.minX < previous.maxXUpper ? { ...previous, maxXUpper: bounds.minX } : undefined;
  }
  if (current.minX > bounds.maxX) {
    return bounds.maxX > previous.minXLower ? { ...previous, minXLower: bounds.maxX } : undefined;
  }
  if (current.maxY < bounds.minY) {
    return bounds.minY < previous.maxYUpper ? { ...previous, maxYUpper: bounds.minY } : undefined;
  }
  if (current.minY > bounds.maxY) {
    return bounds.maxY > previous.minYLower ? { ...previous, minYLower: bounds.maxY } : undefined;
  }
  if (
    bounds.maxX >= previous.minXUpper &&
    bounds.maxY >= previous.minYUpper &&
    bounds.minX <= previous.maxXLower &&
    bounds.minY <= previous.maxYLower
  ) {
    return undefined;
  }
  return {
    ...previous,
    minXUpper: Math.min(previous.minXUpper, bounds.maxX),
    minYUpper: Math.min(previous.minYUpper, bounds.maxY),
    maxXLower: Math.max(previous.maxXLower, bounds.minX),
    maxYLower: Math.max(previous.maxYLower, bounds.minY),
  };
}

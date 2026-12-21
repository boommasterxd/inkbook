import type {
  CellColumnSource,
  CellRange,
  IndexedEntry,
  SpatialBucketSource,
  SpatialColumnSource,
  SpatialMapSource,
} from "./index-state";
import { type SpatialBounds, boundsIntersect } from "./bounds";
import { type SpatialSlotSource, readSpatialSlot } from "./slot-storage";
import { SpatialSet } from "./spatial-set";
import { shouldVisitAxisRange } from "./cell-traversal-policy";

interface QuerySource<Id> {
  readonly cells: CellColumnSource;
  readonly slots: SpatialSlotSource<IndexedEntry<Id>>;
  readonly overflowSlots: Iterable<number>;
  readonly generation: () => number;
}

export interface SpatialQueryStep<Id> {
  readonly ids: readonly Id[];
  readonly workUnits: number;
  readonly done: boolean;
  readonly stale: boolean;
}

type SpatialMatch<Id> = (id: Id, bounds: SpatialBounds) => void;

/** A caller consuming each step synchronously can reuse this storage for its next visit. */
export class SpatialQueryBuffer<Id> implements SpatialQueryStep<Id> {
  public readonly ids: Id[] = [];
  public workUnits = 0;
  public done = false;
  public stale = false;
}

/** Each iterator advance visits at most one column, cell, or candidate slot. */
export class SpatialQueryCursor<Id> {
  private source: QuerySource<Id> | undefined;
  private iterator: Generator<Iterable<number> | undefined, void> | undefined;
  private bucket: Iterator<number> | undefined;
  private orderedSlots: readonly number[] | undefined;
  private nextSlot = 0;
  private seen: Uint32Array | Set<number> | undefined;
  private readonly generation: number;
  private stale = false;
  private readonly bounds: SpatialBounds;

  public constructor(source: QuerySource<Id>, range: CellRange, bounds: SpatialBounds) {
    this.source = source;
    this.generation = source.generation();
    // Dense document slots need one bit each. Keep sparse high-water marks allocation-bounded.
    const words = Math.ceil(source.slots.length / 32);
    this.seen = words <= 2048 ? new Uint32Array(words) : new Set();
    this.bounds = { ...bounds };
    this.iterator = visitBuckets(source, range);
  }

  /** An optional synchronous visitor consumes hits in place instead of collecting IDs. */
  public advance(
    maxWorkUnits: number,
    result = new SpatialQueryBuffer<Id>(),
    visit?: SpatialMatch<Id>,
  ): SpatialQueryStep<Id> {
    if (!Number.isSafeInteger(maxWorkUnits) || maxWorkUnits < 1) {
      throw new RangeError("Spatial query work budget must be a positive safe integer.");
    }
    return this.scan(maxWorkUnits, result, visit);
  }

  /** The caller admits the first visit. Check its shared deadline before every further unit. */
  public visitWhile(
    canContinue: () => boolean,
    result: SpatialQueryBuffer<Id>,
    visit: SpatialMatch<Id>,
  ): SpatialQueryStep<Id> {
    return this.scan(Infinity, result, visit, canContinue);
  }

  private scan(
    maxWorkUnits: number,
    result: SpatialQueryBuffer<Id>,
    visit: SpatialMatch<Id> | undefined,
    canContinue?: () => boolean,
  ): SpatialQueryStep<Id> {
    this.checkGeneration();
    const { ids } = result;
    if (ids.length === 1) {
      ids.pop();
    } else if (ids.length > 1) {
      ids.length = 0;
    }
    let workUnits = 0;
    while (this.iterator !== undefined && workUnits < maxWorkUnits) {
      if (workUnits !== 0 && canContinue?.() === false) {
        break;
      }
      workUnits += 1;
      // Dense buckets hand slots directly to the query. A bucket ending is
      // already charged by the following row, column or overflow transition.
      if (this.orderedSlots !== undefined) {
        if (this.nextSlot < this.orderedSlots.length) {
          this.visitCandidate(this.orderedSlots[this.nextSlot++]!, ids, visit);
          continue;
        }
        this.orderedSlots = undefined;
      } else if (this.bucket !== undefined) {
        const slot = this.bucket.next();
        if (!slot.done) {
          this.visitCandidate(slot.value, ids, visit);
          continue;
        }
        this.bucket = undefined;
      }
      const next = this.iterator.next();
      if (next.done) {
        this.cancel();
      } else if (next.value !== undefined) {
        this.orderedSlots = next.value instanceof SpatialSet ? next.value.orderedValues : undefined;
        this.nextSlot = 0;
        if (this.orderedSlots === undefined) {
          this.bucket = next.value[Symbol.iterator]();
        }
      }
    }
    result.workUnits = workUnits;
    result.done = this.iterator === undefined;
    result.stale = this.stale;
    return result;
  }

  public cancel(): void {
    this.orderedSlots = undefined;
    this.bucket?.return?.();
    this.bucket = undefined;
    this.iterator?.return();
    this.iterator = undefined;
    this.source = undefined;
    this.seen = undefined;
  }

  private checkGeneration(): void {
    if (this.source !== undefined && this.source.generation() !== this.generation) {
      this.stale = true;
      this.cancel();
    }
  }

  /** Count the exact bitmap capacity or conservative Set storage for sparse slots. */
  public memoryUsage(): number {
    const { seen } = this;
    return seen === undefined ? 0 : 512 + (seen instanceof Set ? seen.size * 32 : seen.byteLength);
  }

  private visitCandidate(slot: number, ids: Id[], visit: SpatialMatch<Id> | undefined): void {
    const seen = this.seen!;
    if (seen instanceof Uint32Array) {
      const word = slot >>> 5;
      const mask = 1 << (slot & 31);
      if ((seen[word]! & mask) !== 0) {
        return;
      }
      seen[word] = seen[word]! | mask;
    } else {
      const { size } = seen;
      seen.add(slot);
      if (seen.size === size) {
        return;
      }
    }
    const entry = readSpatialSlot(this.source!.slots, slot);
    if (entry === undefined || !boundsIntersect(entry, this.bounds)) {
      return;
    }
    if (visit === undefined) {
      ids.push(entry.id);
    } else {
      visit(entry.id, entry);
      this.checkGeneration();
    }
  }
}

function* visitBuckets<Id>(
  source: QuerySource<Id>,
  range: CellRange,
): Generator<Iterable<number> | undefined, void> {
  const columns = new QueryAxis<SpatialColumnSource>();
  const rows = new QueryAxis<SpatialBucketSource>();
  columns.reset(source.cells, range.minCellX, range.maxCellX);
  while (columns.next()) {
    yield undefined;
    const column = columns.value;
    if (column === undefined || columns.key < range.minCellX || columns.key > range.maxCellX) {
      continue;
    }
    rows.reset(column, range.minCellY, range.maxCellY);
    while (rows.next()) {
      yield rows.key >= range.minCellY && rows.key <= range.maxCellY ? rows.value : undefined;
      yield undefined;
    }
    yield undefined;
  }
  // Charge the transition from grid to overflow even for an empty grid.
  yield source.overflowSlots;
}

/** Two reusable axis states avoid allocating a generator or coordinate tuple per column. */
class QueryAxis<Value> {
  #coordinate = 0;
  #maximum = 0;
  #entries: MapIterator<[number, Value]> | undefined;
  #map: SpatialMapSource<number, Value> | undefined;
  public key = 0;
  public value: Value | undefined;

  public reset(map: SpatialMapSource<number, Value>, minimum: number, maximum: number): void {
    this.#map = map;
    this.#coordinate = minimum;
    this.#maximum = maximum;
    this.#entries = shouldVisitAxisRange(minimum, maximum, map.size) ? undefined : map.entries();
  }

  public next(): boolean {
    if (this.#entries !== undefined) {
      const next = this.#entries.next();
      if (next.done) {
        return false;
      }
      [this.key, this.value] = next.value;
    } else {
      if (this.#coordinate > this.#maximum) {
        return false;
      }
      this.key = this.#coordinate++;
      this.value = this.#map!.get(this.key);
    }
    return true;
  }
}

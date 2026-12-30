import {
  type BottomHeapEntry,
  bottomHeapEntry,
  pushBottom,
  scanMaximumBottom,
  shouldRebuildExtent,
} from "./max-bottom-heap";
import { type CellRange, type IndexedEntry, type SpatialReplacement } from "./index-state";
import {
  type MutationPorts,
  type PreparedSpatialMutation,
  prepareSpatialMutation,
} from "./mutation-preparation";
import {
  PREPARED_REPLACEMENTS,
  type PreparedSpatialReplacements,
  type SpatialReplacementPreparationPorts,
  type SpatialReplacementPreparationScheduler,
  prepareSpatialReplacements,
  prepareSpatialReplacementsTimeSliced,
} from "./replacement-preparation";
import { createCellRange, createSpatialCellKeys } from "./cell-membership";
import { visitOverflowEntries, visitSpatialCells } from "./cell-query";
import { ExtentRebuild } from "./extent-rebuild";
import type { SpatialBounds } from "./bounds";
import { SpatialEntries } from "./spatial-entries";
import { SpatialFreeSlots } from "./slot-storage";
import { SpatialQueryCursor } from "./query-cursor";
import { SpatialQueryScratch } from "./query-scratch";
import { prepareSpatialMutationTimeSliced } from "./mutation-shadow";
import { prepareSpatialRemoval } from "./removal-preparation";

export type { PreparedSpatialReplacements } from "./replacement-preparation";
export type { SpatialReplacement } from "./index-state";

export const SPATIAL_CELL_SIZE = 256;
export const MAX_ELEMENT_CELLS = 256;
export { MAX_OVERFLOW_ELEMENTS, MAX_SPATIAL_MEMBERSHIPS } from "./capacity";
export const MAX_STALE_EXTENT_POPS = 256;
export const MAX_EXTENT_REBUILD_SLICE = 256;
const EXTENT_BATCH_HEAP_THRESHOLD = 64;

export class UniformSpatialIndex<Id> {
  private entries = new SpatialEntries<Id>();
  private freeSlots = new SpatialFreeSlots();
  private readonly rangeScratch: CellRange = {
    maxCellX: 0,
    maxCellY: 0,
    minCellX: 0,
    minCellY: 0,
    overflow: false,
  };
  private extentHeap: BottomHeapEntry<Id>[] = [];
  private readonly extentBatchHeaps: BottomHeapEntry<Id>[][] = [];
  private extentBatchEntryCount = 0;
  private extentRebuild: ExtentRebuild<Id> | undefined;
  private mutationGeneration = 0;
  private recordVersion = 0;

  public extentCleanupPending = false;
  public extentRebuildRecommended = false;
  public lastExtentStalePops = 0;

  private get slots() {
    return this.entries.slots;
  }

  public get cellCount(): number {
    return this.entries.cellCount;
  }

  public get overflowCount(): number {
    return this.entries.overflowSlots.size;
  }

  public get membershipCount(): number {
    return this.entries.membershipCount;
  }

  public get extentHeapEntryCount(): number {
    return this.extentHeap.length + this.extentBatchEntryCount;
  }

  public get size(): number {
    return this.entries.size;
  }

  public insert(id: Id, bounds: SpatialBounds): void {
    this.insertMany([{ bounds, id }]);
  }

  public insertMany(insertions: readonly SpatialReplacement<Id>[]): void {
    if (insertions.length !== 0) {
      this.prepareMutation([], insertions).commit();
    }
  }

  public prepareMutation(
    removals: readonly Id[],
    insertions: readonly SpatialReplacement<Id>[],
  ): PreparedSpatialMutation {
    return prepareSpatialMutation(removals, insertions, this.mutationPorts());
  }

  public prepareMutationTimeSliced(
    removals: readonly Id[],
    insertions: readonly SpatialReplacement<Id>[],
    scheduler: SpatialReplacementPreparationScheduler,
  ): Promise<PreparedSpatialMutation | "cancelled"> {
    return prepareSpatialMutationTimeSliced(
      removals,
      insertions,
      {
        mutation: this.mutationPorts(),
        entries: this.entries,
        prepareRemoval: (stage, removalScheduler, generation) =>
          prepareSpatialRemoval(
            stage,
            {
              generation: () => this.mutationGeneration,
              fork: () => this.forkRemovalState(),
              remove: (shadow, entry) => shadow.detachEntry(entry, false),
              overflowMaximum: this.entries.overflowMaximum,
              overflowSlots: (shadow) => shadow.entries.overflowSlots,
              overflowBottom: (shadow, slot) => shadow.slots.get(slot)?.maxY,
              setOverflowMaximum: (shadow, maximum) => shadow.entries.setOverflowMaximum(maximum),
              adopt: (shadow) => {
                this.entries = shadow.entries;
                this.freeSlots = shadow.freeSlots;
                this.mutationGeneration += 1;
                this.updateExtentRebuildRecommendation();
                this.beginExtentRebuild();
              },
            },
            removalScheduler,
            generation,
          ),
        createShadow: () => {
          const shadow = new UniformSpatialIndex<Id>();
          shadow.recordVersion = this.recordVersion;
          return shadow;
        },
        appendRetained: (shadow, entry) => {
          const retained = { ...entry, slot: shadow.slots.length };
          shadow.attachEntry(retained, false);
          return retained;
        },
        appendInserted: (shadow, { id, bounds, range }) => {
          const entry = shadow.createEntry(id, bounds, range, shadow.slots.length);
          shadow.attachEntry(entry, false);
          return entry;
        },
        adoptShadow: (shadow, generation, extentHeap) => {
          shadow.extentHeap = extentHeap;
          Object.assign(this, shadow);
          // Uninitialized class fields may be absent from the compiled shadow.
          this.extentRebuild = undefined;
          this.mutationGeneration = generation + 1;
        },
      },
      scheduler,
    );
  }

  private forkRemovalState(): UniformSpatialIndex<Id> {
    const shadow = Object.assign(new UniformSpatialIndex<Id>(), this);
    shadow.entries = this.entries.fork();
    shadow.freeSlots = this.freeSlots.fork();
    return shadow;
  }

  private mutationPorts(): MutationPorts<Id> {
    return {
      get: (id) => this.entries.get(id),
      generation: () => this.mutationGeneration,
      heapEntries: this.extentHeapEntryCount,
      memberships: this.membershipCount,
      overflow: this.overflowCount,
      recordVersion: this.recordVersion,
      range: (bounds) => ({ ...this.prepareRange(bounds) }),
      commit: (removed, inserted) => {
        for (const entry of removed) {
          this.detachEntry(entry);
        }
        for (const { id, bounds, range } of inserted) {
          this.attachEntry(this.createEntry(id, bounds, range, this.takeSlot()));
        }
        this.finishMutation();
      },
    };
  }

  public replace(id: Id, bounds: SpatialBounds): void {
    this.commitPreparedReplacements(this.prepareReplacements([{ bounds, id }]));
  }

  public remove(id: Id): boolean {
    const entry = this.entries.get(id);
    if (entry === undefined) {
      return false;
    }

    this.detachEntry(entry);
    this.finishMutation();
    return true;
  }

  public prepareReplacements(
    replacements: readonly SpatialReplacement<Id>[],
  ): PreparedSpatialReplacements<Id> {
    this.rebuildExtentStep(MAX_EXTENT_REBUILD_SLICE);
    return prepareSpatialReplacements(replacements, this.replacementPreparationPorts());
  }

  public async prepareReplacementsTimeSliced(
    replacements: readonly SpatialReplacement<Id>[],
    scheduler: SpatialReplacementPreparationScheduler,
  ): Promise<PreparedSpatialReplacements<Id> | "cancelled"> {
    this.rebuildExtentStep(MAX_EXTENT_REBUILD_SLICE);
    return prepareSpatialReplacementsTimeSliced(
      replacements,
      this.replacementPreparationPorts(),
      scheduler,
    );
  }

  public commitPreparedReplacements(plan: PreparedSpatialReplacements<Id>): void {
    const state = plan[PREPARED_REPLACEMENTS];
    if (state.owner !== this || state.consumed || state.generation !== this.mutationGeneration) {
      throw new Error("Prepared spatial replacements are stale or belong to another index.");
    }
    state.consumed = true;
    if (plan.replacementCount === 0) {
      return;
    }
    if (state.shadow !== undefined) {
      this.entries = state.shadow;
      state.shadow = undefined;
    } else {
      for (const replacement of state.replacements) {
        this.entries.replace(replacement);
      }
      this.entries.refreshOverflow();
    }
    this.adoptPreparedExtentHeap(state.extentHeap);
    this.recordVersion = state.recordVersion;
    this.finishMutation();
  }

  public beginQuery(bounds: SpatialBounds): SpatialQueryCursor<Id> {
    return new SpatialQueryCursor(
      {
        cells: this.entries.cells,
        generation: () => this.mutationGeneration,
        overflowSlots: this.entries.overflowSlots,
        slots: this.slots,
      },
      { ...this.prepareRange(bounds) },
      bounds,
    );
  }

  public query(bounds: SpatialBounds, scratch: SpatialQueryScratch<Id>): number {
    const range = this.prepareRange(bounds);
    scratch.begin(this.slots.length);

    if (this.cellCount > 0) {
      visitSpatialCells(this.entries.cells, this.slots, range, bounds, scratch);
    }
    visitOverflowEntries(this.entries.overflowSlots, this.slots, bounds, scratch);
    return scratch.count;
  }

  public getMaximumBottom(): number | undefined {
    this.rebuildExtentStep(MAX_EXTENT_REBUILD_SLICE);
    const { stalePops, batchStalePops, cleanupPending, maximum } = scanMaximumBottom(
      this.extentHeap,
      this.extentBatchHeaps,
      this.entries,
      MAX_STALE_EXTENT_POPS,
      this.entries.overflowMaximum,
    );
    this.extentBatchEntryCount -= batchStalePops;
    this.lastExtentStalePops = stalePops;
    this.extentCleanupPending = cleanupPending;
    this.updateExtentRebuildRecommendation();
    this.beginExtentRebuild();
    return maximum;
  }

  public beginExtentRebuild(): boolean {
    if (this.extentRebuild !== undefined || !this.extentRebuildRecommended) {
      return false;
    }

    this.extentRebuild = new ExtentRebuild(this.extentBatchHeaps.length, this.slots.length);
    return true;
  }

  public rebuildExtentStep(maxEntries = MAX_EXTENT_REBUILD_SLICE): boolean {
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > MAX_EXTENT_REBUILD_SLICE) {
      throw new RangeError(
        `Extent rebuild slices must contain 1-${MAX_EXTENT_REBUILD_SLICE} entries.`,
      );
    }

    const rebuild = this.extentRebuild;
    if (rebuild === undefined || !rebuild.advance(this.slots, maxEntries)) {
      return false;
    }

    this.extentHeap = rebuild.heap;
    for (const heap of this.extentBatchHeaps.splice(0, rebuild.batchHeapCount)) {
      this.extentBatchEntryCount -= heap.length;
    }
    this.extentRebuild = undefined;
    this.updateExtentRebuildRecommendation();
    return true;
  }

  private attachEntry(entry: IndexedEntry<Id>, updateExtent = true): void {
    this.entries.insert(entry);
    if (updateExtent && !entry.overflow) {
      this.pushExtentEntry(entry);
    }
  }

  private detachEntry(entry: IndexedEntry<Id>, refreshOverflow = true): void {
    this.entries.remove(entry, refreshOverflow);
    this.freeSlots.push(entry.slot);
  }

  private createEntry(
    id: Id,
    bounds: SpatialBounds,
    range: CellRange,
    slot: number,
  ): IndexedEntry<Id> {
    return this.createEntryAtVersion(id, bounds, range, slot, this.nextRecordVersion());
  }

  private createEntryAtVersion(
    id: Id,
    bounds: SpatialBounds,
    range: CellRange,
    slot: number,
    recordVersion: number,
    cellKeys?: readonly number[],
  ): IndexedEntry<Id> {
    return {
      cellKeys: cellKeys ?? (range.overflow ? [] : createSpatialCellKeys(range)),
      id,
      maxX: bounds.maxX,
      maxY: bounds.maxY,
      minX: bounds.minX,
      minY: bounds.minY,
      overflow: range.overflow,
      recordVersion,
      slot,
    };
  }

  private prepareRange(bounds: SpatialBounds): CellRange {
    return createCellRange(bounds, SPATIAL_CELL_SIZE, MAX_ELEMENT_CELLS, this.rangeScratch);
  }

  private replacementPreparationPorts(): SpatialReplacementPreparationPorts<Id> {
    return {
      createReplacement: (current, bounds, range, version, retainCellKeys) =>
        this.createEntryAtVersion(
          current.id,
          bounds,
          range,
          current.slot,
          version,
          retainCellKeys ? current.cellKeys : undefined,
        ),
      entries: this.entries,
      extentEntry: bottomHeapEntry,
      generation: this.mutationGeneration,
      owner: this,
      prepareRange: (bounds) => ({ ...this.prepareRange(bounds) }),
      recordVersion: this.recordVersion,
    };
  }

  private pushExtentEntry(entry: IndexedEntry<Id>): void {
    pushBottom(this.extentHeap, bottomHeapEntry(entry));
    this.extentRebuild?.append(entry);
  }

  private takeSlot(): number {
    return this.freeSlots.pop() ?? this.slots.length;
  }

  private finishMutation(): void {
    this.mutationGeneration += 1;
    this.updateExtentRebuildRecommendation();
    this.beginExtentRebuild();
    this.rebuildExtentStep(MAX_EXTENT_REBUILD_SLICE);
  }

  private updateExtentRebuildRecommendation(): void {
    this.extentRebuildRecommended = shouldRebuildExtent(
      this.extentHeapEntryCount,
      this.entries.gridEntryCount,
      this.entries.size,
    );
  }

  private adoptPreparedExtentHeap(heap: BottomHeapEntry<Id>[]): void {
    const rebuild = this.extentRebuild;
    if (rebuild !== undefined && heap.length <= EXTENT_BATCH_HEAP_THRESHOLD) {
      if (rebuild.deltaHeap === undefined) {
        rebuild.deltaHeap = [];
        this.extentBatchHeaps.push(rebuild.deltaHeap);
      }
      for (const entry of heap) {
        pushBottom(rebuild.deltaHeap, entry);
      }
      this.extentBatchEntryCount += heap.length;
    } else if (rebuild !== undefined || heap.length > EXTENT_BATCH_HEAP_THRESHOLD) {
      this.extentBatchHeaps.push(heap);
      this.extentBatchEntryCount += heap.length;
    } else {
      for (const entry of heap) {
        pushBottom(this.extentHeap, entry);
      }
    }
  }

  private nextRecordVersion(): number {
    if (this.recordVersion >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Spatial record version capacity is exhausted.");
    }
    this.recordVersion += 1;
    return this.recordVersion;
  }
}

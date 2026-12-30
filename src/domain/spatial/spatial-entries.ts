import type { CellColumns, IndexedEntry, PreparedReplacement } from "./index-state";
import { SpatialMap } from "./spatial-map";
import { SpatialSet } from "./spatial-set";
import { SpatialSlots } from "./slot-storage";
import { maximumOverflowBottom } from "./cell-query";
import { updateSpatialCells } from "./cell-membership";

/** Replacements keep their slot. Only insertion and removal change the ID index. */
export class SpatialEntries<Id> {
  public gridEntryCount = 0;
  public membershipCount = 0;
  public cellCount = 0;
  public overflowMaximum: number | undefined;
  #overflowMaximumDirty = false;

  public constructor(
    private readonly byId = new SpatialMap<Id, number>(),
    public readonly slots = new SpatialSlots<IndexedEntry<Id>>(),
    public readonly cells: CellColumns = new SpatialMap(),
    public readonly overflowSlots = new SpatialSet<number>(),
  ) {}

  public fork(): SpatialEntries<Id> {
    const fork = new SpatialEntries(
      this.byId.fork(),
      this.slots.fork(),
      this.cells.fork(),
      this.overflowSlots.fork(),
    );
    fork.gridEntryCount = this.gridEntryCount;
    fork.membershipCount = this.membershipCount;
    fork.cellCount = this.cellCount;
    fork.overflowMaximum = this.overflowMaximum;
    return fork;
  }

  public get size(): number {
    return this.byId.size;
  }

  public get(id: Id): IndexedEntry<Id> | undefined {
    const slot = this.byId.get(id);
    return slot === undefined ? undefined : this.slots.get(slot);
  }

  public *values(): MapIterator<IndexedEntry<Id>> {
    for (const slot of this.byId.values()) {
      yield this.slots.get(slot)!;
    }
  }

  public insert(entry: IndexedEntry<Id>): void {
    this.byId.set(entry.id, entry.slot);
    this.slots.set(entry.slot, entry);
    this.attachMembership(entry);
  }

  public replace({ current, membershipChanged, replacement }: PreparedReplacement<Id>): void {
    this.slots.set(replacement.slot, replacement);
    if (membershipChanged) {
      this.detachMembership(current);
      this.attachMembership(replacement);
    } else if (current.overflow) {
      this.#overflowMaximumDirty = true;
    }
  }

  public remove(entry: IndexedEntry<Id>, refreshOverflow: boolean): void {
    this.byId.delete(entry.id);
    this.slots.set(entry.slot, undefined);
    this.detachMembership(entry);
    if (refreshOverflow) {
      this.refreshOverflow();
    }
  }

  public refreshOverflow(): void {
    if (this.#overflowMaximumDirty) {
      this.setOverflowMaximum(maximumOverflowBottom(this.overflowSlots, this.slots));
    }
  }

  public setOverflowMaximum(maximum: number | undefined): void {
    this.overflowMaximum = maximum;
    this.#overflowMaximumDirty = false;
  }

  private attachMembership(entry: IndexedEntry<Id>): void {
    if (entry.overflow) {
      this.overflowSlots.add(entry.slot);
      this.overflowMaximum = Math.max(this.overflowMaximum ?? -Infinity, entry.maxY);
      return;
    }
    this.gridEntryCount += 1;
    this.membershipCount += entry.cellKeys.length / 2;
    this.cellCount += updateSpatialCells(this.cells, entry, true);
  }

  private detachMembership(entry: IndexedEntry<Id>): void {
    if (entry.overflow) {
      this.overflowSlots.delete(entry.slot);
      this.#overflowMaximumDirty ||= entry.maxY === this.overflowMaximum;
      return;
    }
    this.gridEntryCount -= 1;
    this.membershipCount -= entry.cellKeys.length / 2;
    this.cellCount += updateSpatialCells(this.cells, entry, false);
  }
}

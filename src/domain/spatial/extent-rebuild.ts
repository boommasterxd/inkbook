import { type BottomHeapEntry, bottomHeapEntry, pushBottom } from "./max-bottom-heap";
import type { IndexedEntry } from "./index-state";
import type { SpatialSlots } from "./slot-storage";

/** Rebuild the extent heap incrementally while recording concurrent grid entries. */
export class ExtentRebuild<Id> {
  public deltaHeap: BottomHeapEntry<Id>[] | undefined;
  public readonly heap: BottomHeapEntry<Id>[] = [];
  private nextSlot = 0;
  private readonly versions = new Map<Id, number>();

  public constructor(
    public readonly batchHeapCount: number,
    private readonly slotLimit: number,
  ) {}

  public advance(slots: SpatialSlots<IndexedEntry<Id>>, maxEntries: number): boolean {
    for (let processed = 0; processed < maxEntries; processed += 1) {
      if (this.nextSlot >= this.slotLimit) {
        return true;
      }
      const entry = slots.get(this.nextSlot++);
      if (entry !== undefined) {
        this.append(entry);
      }
    }
    return false;
  }

  public append(entry: IndexedEntry<Id>): void {
    if (entry.overflow || this.versions.get(entry.id) === entry.recordVersion) {
      return;
    }
    this.versions.set(entry.id, entry.recordVersion);
    pushBottom(this.heap, bottomHeapEntry(entry));
  }
}

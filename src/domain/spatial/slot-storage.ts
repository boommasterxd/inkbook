const SLOT_PAGE_SIZE = 32;

interface SlotPage<Value, Kind> {
  readonly kind: Kind;
  readonly owner: object;
  readonly entries: (Value | undefined)[];
  count: number;
}

type SlotBranch<Value> = SlotPage<SlotTree<Value>, "branch">;
type SlotLeaf<Value> = SlotPage<Value, "leaf">;
type SlotTree<Value> = SlotBranch<Value> | SlotLeaf<Value>;

interface SpatialSlotAccess<Value> {
  readonly length: number;
  readonly get: (slot: number) => Value | undefined;
}

export type SpatialSlotSource<Value> = SpatialSlotAccess<Value> | readonly (Value | undefined)[];

export function readSpatialSlot<Value>(
  slots: SpatialSlotSource<Value>,
  slot: number,
): Value | undefined {
  return "get" in slots ? slots.get(slot) : slots[slot];
}

export class SpatialSlots<Value> implements SpatialSlotAccess<Value> {
  private root: SlotTree<Value> | undefined;
  private owner: object = {};
  private capacity = SLOT_PAGE_SIZE;
  private lastLeaf: SlotLeaf<Value> | undefined;
  private lastPage = -1;
  public length = 0;

  public fork(): SpatialSlots<Value> {
    this.owner = {};
    const fork = new SpatialSlots<Value>();
    fork.root = this.root;
    fork.capacity = this.capacity;
    fork.length = this.length;
    return fork;
  }

  public get(slot: number): Value | undefined {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= this.capacity) {
      return undefined;
    }
    // Consecutive hits in a spatial bucket often share the same immutable leaf.
    const index = Math.floor(slot / SLOT_PAGE_SIZE);
    if (this.lastPage === index) {
      return this.lastLeaf?.entries[slot % SLOT_PAGE_SIZE];
    }
    let page = this.root;
    let divisor = this.capacity / SLOT_PAGE_SIZE;
    while (page?.kind === "branch") {
      page = page.entries[Math.floor(slot / divisor) % SLOT_PAGE_SIZE];
      divisor /= SLOT_PAGE_SIZE;
    }
    this.lastPage = index;
    this.lastLeaf = page;
    return page?.entries[slot % SLOT_PAGE_SIZE];
  }

  public set(slot: number, value: Value | undefined): void {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Spatial slots require a nonnegative safe-integer address and length.");
    }
    this.lastPage = -1;
    this.lastLeaf = undefined;
    this.length = Math.max(this.length, slot + 1);
    if (value === undefined && (this.root === undefined || slot >= this.capacity)) {
      return;
    }
    while (slot >= this.capacity) {
      if (this.root !== undefined) {
        const parent: SlotBranch<Value> = createSlotPage(this.owner, "branch");
        parent.entries[0] = this.root;
        parent.count = 1;
        this.root = parent;
      }
      this.capacity *= SLOT_PAGE_SIZE;
    }
    this.root = writeSlotPage(this.root, slot, value, this.capacity / SLOT_PAGE_SIZE, this.owner);
    this.compactRoot();
  }

  private compactRoot(): void {
    if (this.root === undefined) {
      this.capacity = SLOT_PAGE_SIZE;
    }
    while (
      this.root?.kind === "branch" &&
      this.root.count === 1 &&
      this.root.entries[0] !== undefined
    ) {
      [this.root] = this.root.entries;
      this.capacity /= SLOT_PAGE_SIZE;
    }
  }
}

function createSlotPage<Value, Kind>(owner: object, kind: Kind): SlotPage<Value, Kind> {
  const entries: (Value | undefined)[] = [];
  entries.length = SLOT_PAGE_SIZE;
  return { owner, count: 0, entries, kind };
}

function writeSlotPage<Value>(
  page: SlotTree<Value> | undefined,
  slot: number,
  value: Value | undefined,
  divisor: number,
  owner: object,
): SlotTree<Value> | undefined {
  const offset = Math.floor(slot / divisor) % SLOT_PAGE_SIZE;
  if (divisor === 1) {
    const leaf = page?.kind === "leaf" ? page : undefined;
    return writeSlotEntry(leaf, offset, value, owner, "leaf");
  }
  const branch = page?.kind === "branch" ? page : undefined;
  const next = writeSlotPage(branch?.entries[offset], slot, value, divisor / SLOT_PAGE_SIZE, owner);
  return writeSlotEntry(branch, offset, next, owner, "branch");
}

function writeSlotEntry<Value, Kind>(
  page: SlotPage<Value, Kind> | undefined,
  offset: number,
  next: Value | undefined,
  owner: object,
  kind: Kind,
): SlotPage<Value, Kind> | undefined {
  const previous = page?.entries[offset];
  if (previous === next) {
    return page;
  }
  const source = page ?? createSlotPage<Value, Kind>(owner, kind);
  const writable =
    source.owner === owner
      ? source
      : { owner, count: source.count, entries: source.entries.slice(), kind };
  writable.entries[offset] = next;
  writable.count += Number(previous === undefined) - Number(next === undefined);
  return writable.count === 0 ? undefined : writable;
}

interface FreeSlot {
  readonly slot: number;
  readonly next: FreeSlot | undefined;
}

export class SpatialFreeSlots {
  private head: FreeSlot | undefined;

  public fork(): SpatialFreeSlots {
    const fork = new SpatialFreeSlots();
    fork.head = this.head;
    return fork;
  }

  public push(slot: number): void {
    this.head = { slot, next: this.head };
  }

  public pop(): number | undefined {
    const { head } = this;
    this.head = head?.next;
    return head?.slot;
  }
}

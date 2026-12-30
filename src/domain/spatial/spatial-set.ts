import { SpatialMap } from "./spatial-map";

// Keep a bounded insertion-order prefix. A dense tail never needs to reinsert it.
const DENSE_BUCKET_SIZE = 32;

export class SpatialSet<Value extends number> {
  #ordered: readonly Value[] | undefined;
  #revision = 0;

  public constructor(
    private readonly prefix: Set<Value> = new Set(),
    private tail?: SpatialMap<Value, true>,
  ) {}

  public get size(): number {
    return this.prefix.size + (this.tail?.size ?? 0);
  }

  public fork(): SpatialSet<Value> {
    const fork = new SpatialSet(new Set(this.prefix), this.tail?.fork());
    fork.#ordered = this.#ordered;
    return fork;
  }

  public add(value: Value): this {
    if (!this.tail && this.prefix.size < DENSE_BUCKET_SIZE) {
      this.prefix.add(value);
    } else if (!this.prefix.has(value)) {
      (this.tail ??= new SpatialMap<Value, true>()).set(value, true);
    }
    this.#ordered = undefined;
    this.#revision++;
    return this;
  }

  public delete(value: Value): boolean {
    if (!this.prefix.delete(value) && !this.tail?.delete(value)) {
      return false;
    }
    if (this.tail?.size === 0) {
      this.tail = undefined;
    }
    this.#ordered = undefined;
    this.#revision++;
    return true;
  }

  /** A completed dense walk is immutable. A mutation drops only this fork's reference. */
  public get orderedValues(): readonly Value[] | undefined {
    return this.#ordered;
  }

  public [Symbol.iterator](): MapIterator<Value> {
    if (this.#ordered !== undefined) {
      return this.#ordered.values();
    }
    return this.size < DENSE_BUCKET_SIZE ? this.members() : this.collect();
  }

  private members(): MapIterator<Value> {
    return this.tail ? this.joined(this.tail) : this.prefix.keys();
  }

  private *joined(tail: SpatialMap<Value, true>): MapIterator<Value> {
    yield* this.prefix;
    yield* tail.keys();
  }

  /** Fill only during admitted visits. Abandoned and stale walks publish nothing. */
  private *collect(): MapIterator<Value> {
    const revision = this.#revision;
    const ordered: Value[] = [];
    ordered.length = this.size;
    let index = 0;
    for (const value of this.members()) {
      ordered[index++] = value;
      yield value;
    }
    if (revision === this.#revision && index === this.size) {
      this.#ordered = ordered;
    }
  }
}

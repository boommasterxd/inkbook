import { SpatialMap } from "./spatial-map";

// Keep sparse cells on the tree. A flat array pays for its header only on dense cells.
const DENSE_BUCKET_SIZE = 32;

export class SpatialSet<Value> {
  #ordered: readonly Value[] | undefined;
  #revision = 0;

  public constructor(private readonly values = new SpatialMap<Value, true>()) {}

  public get size(): number {
    return this.values.size;
  }

  public fork(): SpatialSet<Value> {
    const fork = new SpatialSet(this.values.fork());
    fork.#ordered = this.#ordered;
    return fork;
  }

  public add(value: Value): this {
    this.values.set(value, true);
    this.#ordered = undefined;
    this.#revision++;
    return this;
  }

  public delete(value: Value): boolean {
    if (!this.values.delete(value)) {
      return false;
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
    return this.size < DENSE_BUCKET_SIZE ? this.values.keys() : this.collect();
  }

  /** Fill only during admitted visits. Abandoned and stale walks publish nothing. */
  private *collect(): MapIterator<Value> {
    const revision = this.#revision;
    const ordered: Value[] = [];
    ordered.length = this.size;
    let index = 0;
    for (const value of this.values.keys()) {
      ordered[index++] = value;
      yield value;
    }
    if (revision === this.#revision && index === this.size) {
      this.#ordered = ordered;
    }
  }
}

interface LruEntry<T> {
  readonly id: string;
  readonly bytes: number;
  readonly value: T;
  readonly version: number;
  older: LruEntry<T> | undefined;
  newer: LruEntry<T> | undefined;
}

export interface LruStatistics {
  readonly bytes: number;
  readonly entries: number;
  readonly evictions: number;
  readonly hits: number;
}

/** A small entry-and-byte bounded LRU whose replacement releases the old value immediately. */
export class BoundedVersionLru<T> {
  readonly #entries = new Map<string, LruEntry<T>>();
  readonly #maximumBytes: number;
  readonly #onRemoval: ((id: string, value: T) => void) | undefined;
  readonly #maximumEntries: number;
  #oldest: LruEntry<T> | undefined;
  #newest: LruEntry<T> | undefined;
  #bytes = 0;
  #evictions = 0;
  #hits = 0;

  public constructor(
    maximumEntries: number,
    maximumBytes: number,
    onRemoval?: (id: string, value: T) => void,
  ) {
    this.#onRemoval = onRemoval;
    assertPositiveSafeInteger(maximumEntries, "maximumEntries");
    assertPositiveSafeInteger(maximumBytes, "maximumBytes");
    this.#maximumEntries = maximumEntries;
    this.#maximumBytes = maximumBytes;
  }

  public get retainedBytes(): number {
    return this.#bytes;
  }

  public get oldestId(): string | undefined {
    return this.#oldest?.id;
  }

  /** Inspect ownership without promoting or invalidating an entry. */
  public peek(id: string): T | undefined {
    return this.#entries.get(id)?.value;
  }

  public get(id: string, version: number): T | undefined {
    return this.access(id, version, "retain");
  }

  public take(id: string, version: number): T | undefined {
    return this.access(id, version, "take");
  }

  private access(id: string, version: number, mode: "retain" | "take"): T | undefined {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.version !== version) {
      this.delete(id);
      return undefined;
    }
    if (mode === "retain") {
      if (entry !== this.#newest) {
        this.unlink(entry);
        this.append(entry);
      }
    } else {
      this.remove(entry);
    }
    this.#hits += 1;
    return entry.value;
  }

  public set(id: string, version: number, value: T, bytes: number): void {
    assertNonNegativeSafeInteger(bytes, "bytes");
    this.delete(id);
    if (bytes > this.#maximumBytes) {
      return;
    }
    const entry = { id, bytes, value, version, older: undefined, newer: undefined };
    this.#entries.set(id, entry);
    this.append(entry);
    this.#bytes += bytes;
    this.evictToLimits();
  }

  public delete(id: string): boolean {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return false;
    }
    this.remove(entry);
    return true;
  }

  // Reads change only the recency links. Re-inserting hot IDs into a Map
  // forces periodic hash-table rebuilds while navigating large drawings.
  private append(entry: LruEntry<T>): void {
    entry.older = this.#newest;
    entry.newer = undefined;
    if (this.#newest === undefined) {
      this.#oldest = entry;
    } else {
      this.#newest.newer = entry;
    }
    this.#newest = entry;
  }

  private unlink(entry: LruEntry<T>): void {
    const { older, newer } = entry;
    if (older === undefined) {
      this.#oldest = newer;
    } else {
      older.newer = newer;
    }
    if (newer === undefined) {
      this.#newest = older;
    } else {
      newer.older = older;
    }
  }

  private remove(entry: LruEntry<T>): void {
    this.unlink(entry);
    this.#entries.delete(entry.id);
    this.#bytes -= entry.bytes;
    this.#onRemoval?.(entry.id, entry.value);
  }

  public clear(): void {
    if (this.#onRemoval !== undefined) {
      for (let entry = this.#oldest; entry !== undefined; entry = entry.newer) {
        this.#onRemoval(entry.id, entry.value);
      }
    }
    this.#oldest = undefined;
    this.#newest = undefined;
    this.#entries.clear();
    this.#bytes = 0;
  }

  public resetStatistics(): void {
    this.#evictions = 0;
    this.#hits = 0;
  }

  /** Evicts owned entries to leave room for another bounded index sharing this byte budget. */
  public trimToBytes(maximumBytes: number): void {
    assertNonNegativeSafeInteger(maximumBytes, "maximumBytes");
    this.evictToLimits(Math.min(maximumBytes, this.#maximumBytes));
  }

  public statistics(): LruStatistics {
    return {
      bytes: this.#bytes,
      entries: this.#entries.size,
      evictions: this.#evictions,
      hits: this.#hits,
    };
  }

  private evictToLimits(maximumBytes = this.#maximumBytes): void {
    while (this.#entries.size > this.#maximumEntries || this.#bytes > maximumBytes) {
      const oldest = this.#oldest;
      if (oldest === undefined) {
        return;
      }
      this.remove(oldest);
      this.#evictions += 1;
    }
  }
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
}

function assertNonNegativeSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
}

import { BoundedVersionLru } from "../../../domain/cache/bounded-version-lru";

interface GeometryAlias {
  readonly key: string;
  readonly version: number | undefined;
}

/** Bounded ID/version access keys; contours remain owned by the geometry cache. */
export class SceneGeometryAliases {
  readonly #entries: BoundedVersionLru<GeometryAlias>;
  // Most contours belong to a single ID. Only shared contours need a reverse set.
  readonly #owners = new Map<string, string | Set<string>>();
  readonly #maximumBytes: number;
  readonly #maximumEntries: number;

  public constructor(maximumEntries: number, maximumBytes: number) {
    this.#maximumBytes = maximumBytes;
    this.#maximumEntries = maximumEntries;
    this.#entries = new BoundedVersionLru(maximumEntries, maximumBytes, (id, alias) => {
      const owners = this.#owners.get(alias.key);
      if (owners === id) {
        this.#owners.delete(alias.key);
      } else if (owners !== undefined && typeof owners !== "string") {
        owners.delete(id);
        if (owners.size === 0) {
          this.#owners.delete(alias.key);
        }
      }
    });
  }

  public read(id: string, version: number): string | undefined {
    const alias = this.#entries.get(id, 0);
    return alias?.version === version ? alias.key : undefined;
  }

  /** Availability probes do not promote aliases before the actual contour access. */
  public peek(id: string, version: number): string | undefined {
    const alias = this.#entries.peek(id);
    return alias?.version === version ? alias.key : undefined;
  }

  public retain(id: string, version: number | undefined, key: string): void {
    const previous = this.#entries.peek(id);
    if (previous?.key === key && (version === undefined || previous.version === version)) {
      this.#entries.get(id, 0);
      return;
    }
    const bytes = 128 + (id.length + key.length) * 2;
    if (bytes > this.#maximumBytes) {
      return;
    }
    const alias = { key, version };
    this.#entries.set(id, 0, alias, bytes);
    const owners = this.#owners.get(key);
    if (owners === undefined) {
      this.#owners.set(key, id);
    } else if (typeof owners === "string") {
      this.#owners.set(key, new Set([owners, id]));
    } else {
      owners.add(id);
    }
  }

  public invalidate(id: string): string | undefined {
    const key = this.#entries.peek(id)?.key;
    this.#entries.delete(id);
    return key;
  }

  public hasOwners(key: string): boolean {
    return this.#owners.has(key);
  }

  public invalidateKey(key: string): void {
    const owners = this.#owners.get(key);
    if (typeof owners === "string") {
      this.#entries.delete(owners);
    } else if (owners !== undefined) {
      for (const id of owners) {
        this.#entries.delete(id);
      }
    }
  }

  public release(): void {
    this.#owners.clear();
    this.#entries.clear();
  }

  public memoryUsage(): number {
    return this.#entries.retainedBytes;
  }

  public availableBytes(): number {
    if (this.#entries.statistics().entries >= this.#maximumEntries) {
      return 0;
    }
    return this.#maximumBytes - this.memoryUsage();
  }
}

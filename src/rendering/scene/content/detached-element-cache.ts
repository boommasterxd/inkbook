import {
  type MountedSceneElement,
  setMountedElementFade,
  setMountedElementMotion,
  updateMountedPaint,
  updatePreviewTransform,
} from "./mounted-element";
import type { MutableSceneInstrumentation, SceneElementRecord, SceneStorePort } from "../types";
import { ConnectedRootOrder } from "./connected-root-order";
import { DETACHED_ELEMENT_CACHE_MAX_BYTES } from "../constants";
import { VersionedCache } from "../../../domain/cache/versioned-cache";

/** Owns only complete detached committed roots, independently of mounted order. */
export class DetachedSceneElementCache extends VersionedCache<MountedSceneElement> {
  readonly #order = new ConnectedRootOrder();
  #roots = 0;
  #rootEvictions = 0;

  public constructor(private readonly maximumBytes = DETACHED_ELEMENT_CACHE_MAX_BYTES) {
    // Positive entry bytes bound entry count without an independent count eviction.
    super(maximumBytes, maximumBytes, (_id, entry) => this.forget(entry));
  }

  public retain(entry: MountedSceneElement, isNeeded?: (id: string) => boolean): boolean {
    // Image decoders belong only to visible roots and bounded active motion snapshots.
    if (entry.image !== undefined) {
      return false;
    }
    // Partial exits and transient preview geometry cannot become committed revisits.
    if (
      !this.retentionEnabled ||
      entry.displayedPathParts !== entry.pathParts ||
      connected(entry)
    ) {
      return false;
    }
    if (this.peekCached(entry.id) === entry) {
      return true;
    }
    const bytes = detachedElementBytes(entry);
    if (bytes > this.maximumBytes) {
      return false;
    }
    if (this.cachedBytes + bytes > this.maximumBytes) {
      this.invalidate(entry.id);
    }
    while (this.cachedBytes + bytes > this.maximumBytes) {
      const oldest = this.oldestCachedId;
      if (oldest === undefined || isNeeded?.(oldest)) {
        return false;
      }
      this.invalidate(oldest);
      this.#rootEvictions += 1;
    }
    this.retainCached(entry.id, entry.geometryVersion, entry, bytes);
    this.#roots += entry.group === null ? entry.paths.length : 1;
    return true;
  }

  public registerMounted(
    entry: MountedSceneElement,
    store?: SceneStorePort,
    successor?: MountedSceneElement,
  ): void {
    this.#order.add(entry, store, successor);
  }

  public unregisterMounted(id: string): void {
    this.#order.remove(id);
  }

  public invalidateRanks(): void {
    this.#order.invalidateRanks();
  }

  public successor(
    record: Pick<SceneElementRecord, "id" | "rank" | "band">,
  ): MountedSceneElement | undefined {
    return this.#order.successor(record);
  }

  public get retainedRoots(): number {
    return this.#roots;
  }

  public dispose(): void {
    this.release();
    this.#order.clear();
  }

  public override statistics(): ReturnType<VersionedCache<MountedSceneElement>["statistics"]> {
    const statistics = super.statistics();
    return { ...statistics, evictions: statistics.evictions + this.#rootEvictions };
  }

  public override resetStatistics(): void {
    super.resetStatistics();
    this.#rootEvictions = 0;
  }

  public take(
    record: SceneElementRecord,
    instrumentation: MutableSceneInstrumentation,
  ): MountedSceneElement | undefined {
    const entry = this.takeCached(record.id, record.geometryVersion);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.fadeActive) {
      setMountedElementFade(entry, null);
    }
    setMountedElementMotion(entry, null);
    if (entry.paintVersion !== record.paintVersion) {
      updateMountedPaint(entry, record, entry.pathParts, instrumentation);
    }
    entry.displayedElement = record.element;
    entry.band = record.band;
    entry.rank = record.rank;
    entry.committedOrderEpoch = 0;
    entry.detachedPathCount = 0;
    updatePreviewTransform(entry, null, 0, null, instrumentation);
    return entry;
  }

  public memoryUsage(): number {
    return this.cachedBytes + this.#order.memoryUsage();
  }

  private forget(entry: MountedSceneElement): void {
    this.#roots -= entry.group === null ? entry.paths.length : 1;
  }
}

function connected(entry: MountedSceneElement): boolean {
  if (entry.group !== null) {
    return entry.group.parentNode !== null;
  }
  for (const path of entry.paths) {
    if (path.node.parentNode !== null) {
      return true;
    }
  }
  return false;
}

/** Conservative owned-storage estimate; browser allocator overhead is implementation-specific. */
function detachedElementBytes(entry: MountedSceneElement): number {
  const elementBytes =
    entry.displayedElement.kind === "stroke" ? entry.displayedElement.points.length * 8 : 256;
  let pathBytes = 0;
  for (const path of entry.paths) {
    pathBytes += 512 + path.appliedD.length * 2;
  }
  return (
    576 +
    // A detached entry may retain its six-coefficient preview matrix until take/release.
    6 * 8 +
    entry.id.length * 2 +
    elementBytes +
    (entry.text?.memoryUsage() ?? 0) +
    (entry.group === null ? 0 : 512) +
    pathBytes
  );
}

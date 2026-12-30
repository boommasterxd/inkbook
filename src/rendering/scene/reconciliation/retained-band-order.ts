import type { MountedSceneElement } from "../content/mounted-element";
import type { RenderBand } from "../../../domain/commands/render-bands";
import type { SceneStorePort } from "../types";
import { mountedRootCount } from "./root-placement";
import { readSceneRank } from "../scene-records";

export interface PublishedBands {
  readonly ids: Readonly<Record<RenderBand, readonly (string | undefined)[]>>;
  readonly counts: Readonly<Record<RenderBand, number>>;
}

interface OrderSource {
  readonly mounted: ReadonlyMap<string, MountedSceneElement>;
  readonly store: SceneStorePort;
}

/**
 * Read the previous and desired orders together, backwards. A longest decreasing
 * subsequence of current Store ranks in the physical order can stay in place.
 * Verify both sequences: old ranks can be stale after a deletion and an append.
 */
export class RetainedBandOrder {
  readonly #tails: Float64Array;
  readonly #indices: Uint32Array;
  readonly #previous: Int32Array;
  #parent: ParentNode | undefined;
  #successor: SVGElement | undefined;
  #rootCount = 0;
  #rank = Infinity;
  #cursor: number;
  #length = 0;

  public constructor(
    private readonly published: readonly (string | undefined)[],
    count: number,
  ) {
    this.#tails = new Float64Array(count);
    this.#indices = new Uint32Array(count);
    this.#previous = new Int32Array(count);
    this.#cursor = count;
  }

  public get bytes(): number {
    return this.#tails.byteLength + this.#indices.byteLength + this.#previous.byteLength;
  }

  public stage(entry: MountedSceneElement, source: OrderSource): boolean {
    const index = --this.#cursor;
    const id = this.published[index];
    const target = entry.group ?? entry.paths[0]?.node;
    if (target === undefined || id === undefined || entry.detachedPathCount !== 0) {
      return false;
    }
    this.#parent ??= target.parentNode ?? undefined;
    const old = id === entry.id ? entry : source.mounted.get(id);
    if (
      !this.#parent ||
      target.parentNode !== this.#parent ||
      old?.band !== entry.band ||
      !this.#verifyRoots(old)
    ) {
      return false;
    }
    const rank = readSceneRank(source.store, entry.id);
    const previous = id === entry.id ? rank : readSceneRank(source.store, id);
    if (rank === undefined || rank >= this.#rank || previous === undefined) {
      return false;
    }
    this.#rank = rank;
    this.#append(index, previous);
    return true;
  }

  /** Count and verify all siblings, including the body and fill paths of an arrow. */
  #verifyRoots(entry: MountedSceneElement): boolean {
    const count = mountedRootCount(entry);
    if (count === 0 || entry.detachedPathCount !== 0) {
      return false;
    }
    for (let index = count - 1; index >= 0; index -= 1) {
      const root = entry.group ?? entry.paths[index]!.node;
      if (
        root.parentNode !== this.#parent ||
        (this.#successor && root.compareDocumentPosition(this.#successor) !== 4)
      ) {
        return false;
      }
      this.#successor = root;
    }
    this.#rootCount += count;
    return true;
  }

  #append(index: number, rank: number): void {
    const position = this.#position(rank);
    this.#previous[index] = position === 0 ? -1 : this.#indices[position - 1]!;
    this.#tails[position] = rank;
    this.#indices[position] = index;
    if (position === this.#length) {
      this.#length += 1;
    }
  }

  #position(rank: number): number {
    let high = this.#length;
    if (high === 0 || this.#tails[high - 1]! > rank) {
      return high;
    }
    let low = 0;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.#tails[middle]! > rank) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }

  /** Partial bands and selection wrappers retain the general placement path. */
  public first(parent: SVGGElement): string | undefined {
    if (
      this.#cursor !== 0 ||
      this.#parent !== parent ||
      parent.childElementCount !== this.#rootCount
    ) {
      return undefined;
    }
    this.#cursor = this.#indices[this.#length - 1]!;
    return this.published[this.#cursor];
  }

  public next(): string | undefined {
    this.#cursor = this.#previous[this.#cursor]!;
    return this.published[this.#cursor];
  }
}

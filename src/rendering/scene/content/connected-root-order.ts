import type { SceneElementRecord, SceneStorePort } from "../types";
import type { MountedSceneElement } from "./mounted-element";
import type { RenderBand } from "../../../domain/commands/render-bands";
import { readSceneRank } from "../scene-records";

interface RootBlock {
  readonly band: RenderBand;
  readonly entries: ConnectedRoot[];
}

interface ConnectedRoot {
  readonly entry: MountedSceneElement;
  readonly registeredRank: number;
  block: RootBlock;
  epoch: number;
  rank: number;
}

const MAXIMUM_BLOCK_ENTRIES = 128;

/** Bounded blocks avoid moving a complete retained band for each new SVG root. */
export class ConnectedRootOrder {
  readonly #bands: Record<RenderBand, RootBlock[]> = { image: [], content: [], highlight: [] };
  readonly #owners = new Map<string, ConnectedRoot>();
  #epoch = 0;
  #store: SceneStorePort | undefined;

  public invalidateRanks(): void {
    this.#epoch += 1;
  }

  public add(
    entry: MountedSceneElement,
    store?: SceneStorePort,
    successor?: MountedSceneElement,
  ): void {
    this.#store = store ?? this.#store;
    const owner = this.#owners.get(entry.id);
    if (owner !== undefined) {
      if (
        owner.entry === entry &&
        owner.block.band === entry.band &&
        owner.registeredRank === entry.rank
      ) {
        return;
      }
      this.remove(entry.id);
    }
    const blocks = this.#bands[entry.band];
    const { block, position } = this.insertionPoint(entry, blocks, successor);
    const root = { entry, block, registeredRank: entry.rank, rank: entry.rank, epoch: this.#epoch };
    if (position === block.entries.length) {
      block.entries.push(root);
    } else {
      block.entries.splice(position, 0, root);
    }
    this.#owners.set(entry.id, root);
    if (block.entries.length <= MAXIMUM_BLOCK_ENTRIES) {
      return;
    }
    const next = { band: block.band, entries: block.entries.splice(MAXIMUM_BLOCK_ENTRIES / 2) };
    blocks.splice(blocks.indexOf(block) + 1, 0, next);
    for (const moved of next.entries) {
      moved.block = next;
    }
  }

  public remove(id: string): void {
    const owner = this.#owners.get(id);
    if (owner === undefined) {
      return;
    }
    this.#owners.delete(id);
    const { block } = owner;
    block.entries.splice(block.entries.indexOf(owner), 1);
    if (block.entries.length >= MAXIMUM_BLOCK_ENTRIES / 4) {
      return;
    }
    const blocks = this.#bands[block.band];
    const position = blocks.indexOf(block);
    if (block.entries.length === 0) {
      blocks.splice(position, 1);
      return;
    }
    const neighbor = blocks[position + 1] ?? blocks[position - 1];
    if (
      neighbor === undefined ||
      block.entries.length + neighbor.entries.length > MAXIMUM_BLOCK_ENTRIES
    ) {
      return;
    }
    const left = blocks.indexOf(neighbor) < position ? neighbor : block;
    const right = left === block ? neighbor : block;
    left.entries.push(...right.entries);
    for (const moved of right.entries) {
      moved.block = left;
    }
    blocks.splice(blocks.indexOf(right), 1);
  }

  public successor(
    record: Pick<SceneElementRecord, "id" | "rank" | "band">,
  ): MountedSceneElement | undefined {
    const blocks = this.#bands[record.band];
    const block = blocks[this.blockIndex(record, blocks)];
    return block?.entries[this.entryIndex(record, block.entries)]?.entry;
  }

  public memoryUsage(): number {
    return this.#owners.size * 112;
  }

  public clear(): void {
    this.#owners.clear();
    this.#bands.image.length = 0;
    this.#bands.content.length = 0;
    this.#bands.highlight.length = 0;
    this.#store = undefined;
  }

  /** Reuse the publication gap only if the current ranks still bracket this root. */
  private insertionPoint(
    entry: MountedSceneElement,
    blocks: RootBlock[],
    successor: MountedSceneElement | undefined,
  ): { block: RootBlock; position: number } {
    if (blocks.length === 0) {
      const block = { band: entry.band, entries: [] };
      blocks.push(block);
      return { block, position: 0 };
    }
    if (successor === undefined) {
      const block = blocks[blocks.length - 1]!;
      const position = block.entries.length;
      if (this.earlier(block.entries[position - 1]!, entry)) {
        return { block, position };
      }
    } else {
      const next = this.#owners.get(successor.id);
      if (next !== undefined && next.block.band === entry.band && !this.earlier(next, entry)) {
        const { block } = next;
        const position = block.entries.indexOf(next);
        const previous = block.entries[position - 1];
        if (
          previous !== undefined
            ? this.earlier(previous, entry)
            : position === 0 && block === blocks[0]
        ) {
          return { block, position };
        }
      }
    }
    const index = this.blockIndex(entry, blocks);
    const block = blocks[index] ?? blocks[index - 1]!;
    return { block, position: this.entryIndex(entry, block.entries) };
  }

  private blockIndex(
    record: Pick<SceneElementRecord, "id" | "rank">,
    blocks: readonly RootBlock[],
  ): number {
    let low = 0;
    let high = blocks.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const { entries } = blocks[middle]!;
      if (this.earlier(entries[entries.length - 1]!, record)) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }

  private entryIndex(
    record: Pick<SceneElementRecord, "id" | "rank">,
    entries: readonly ConnectedRoot[],
  ): number {
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.earlier(entries[middle]!, record)) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }

  private earlier(root: ConnectedRoot, record: Pick<SceneElementRecord, "id" | "rank">): boolean {
    if (root.epoch !== this.#epoch) {
      root.rank = readSceneRank(this.#store, root.entry.id) ?? root.entry.rank;
      root.epoch = this.#epoch;
    }
    return (
      root.rank < record.rank ||
      (root.rank === record.rank && root.entry.id.localeCompare(record.id) <= 0)
    );
  }
}

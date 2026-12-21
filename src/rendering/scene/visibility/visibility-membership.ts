import type { MutableBandVisibility, VisibilityDelta, VisibilityResult } from "./visibility-types";
import { RENDER_BANDS, type RenderBand } from "../../../domain/commands/render-bands";
import { intersects, reusableVisibilityEnvelope, sameBounds } from "./visibility-bounds";
import type { Bounds } from "../../../domain/geometry/primitives";
import type { SceneElementRecord } from "../types";

interface MembershipSnapshot {
  readonly source: VisibilityResult;
  readonly bounds: Bounds;
}

interface AppendSnapshot extends MembershipSnapshot {
  readonly added: SceneElementRecord;
}

interface TailRemoval extends MembershipSnapshot {
  readonly removed: string;
  readonly band: RenderBand;
}

interface RemovalSnapshot extends MembershipSnapshot {
  readonly image: string[];
  readonly content: string[];
  readonly highlight: string[];
  readonly exited: string[];
  band: RenderBand;
  index: number;
}

/** Reuses only committed membership; unfinished copies never mutate published arrays. */
export class VisibilityMembershipReuse {
  #generation = 0;
  #proof: VisibilityResult | undefined;
  #pending: RemovalSnapshot | AppendSnapshot | TailRemoval | undefined;
  #ranksDirty = false;

  public constructor(
    private readonly source: {
      readonly current: () => VisibilityResult;
      readonly bounds: () => Bounds | undefined;
      readonly bands: Record<RenderBand, MutableBandVisibility>;
      readonly enter: (record: SceneElementRecord) => void;
      readonly ready: () => boolean;
      readonly contains: (id: string) => boolean;
      readonly updateRank: (id: string, rank: number) => void;
    },
  ) {}

  public get ranksDirty(): boolean {
    return this.#ranksDirty;
  }

  /** A finished publication can survive a measurement. A staged edit cannot. */
  public get proven(): boolean {
    return this.#proof !== undefined;
  }

  public invalidate(): void {
    this.#generation += 1;
    this.#proof = undefined;
    this.#pending = undefined;
  }

  public ranksFresh(): void {
    this.#ranksDirty = false;
  }

  public beginCommit(visibility: VisibilityResult): number | undefined {
    return this.source.ready() && this.matches(visibility) ? this.#generation : undefined;
  }

  public updateRank(id: string, rank: number): void {
    this.source.updateRank(id, rank);
  }

  public finishCommit(
    visibility: VisibilityResult,
    generation: number | undefined,
    ranksFresh = false,
  ): void {
    if (generation === this.#generation && this.source.ready() && this.matches(visibility)) {
      this.#proof = visibility;
      if (ranksFresh) {
        this.ranksFresh();
      }
    }
  }

  public begin(change?: SceneElementRecord | string): boolean {
    const bounds = this.source.bounds();
    const source = this.#proof;
    if (source === undefined || bounds === undefined || !this.source.ready()) {
      return false;
    }
    if (!this.matches(source)) {
      return false;
    }
    if (typeof change === "object") {
      // Earlier removals can shift absolute ranks. Their relative order is
      // still exact. Leave ranks dirty until a full query refreshes them.
      if (this.source.contains(change.id)) {
        return false;
      }
      this.#pending = { source, bounds, added: change };
    } else {
      this.#pending = this.removal(source, bounds, change);
    }
    this.#proof = undefined;
    this.#generation += 1;
    return true;
  }

  private removal(
    source: VisibilityResult,
    bounds: Bounds,
    removed?: string,
  ): RemovalSnapshot | TailRemoval {
    // Undoing a stroke usually removes the last visible member. All earlier
    // visible ranks remain valid. Hidden successors read their rank on entry.
    if (removed !== undefined) {
      for (const band of RENDER_BANDS) {
        const { ids, count } = source[band];
        if (count > 0 && ids[count - 1] === removed) {
          return { source, bounds, removed, band };
        }
      }
    }
    this.#ranksDirty = true;
    return {
      source,
      bounds,
      image: [],
      content: [],
      highlight: [],
      exited: [],
      band: RENDER_BANDS[0],
      index: 0,
    };
  }

  public advance(
    bounds: Bounds,
    retained: Bounds,
    deadline: number,
    now: () => number,
    allowed: boolean,
  ): VisibilityDelta | "pending" | undefined {
    const pending = this.#pending;
    if (pending === undefined) {
      return undefined;
    }
    if (!allowed || !this.matches(pending.source)) {
      this.invalidate();
      return undefined;
    }
    if ("added" in pending || "removed" in pending) {
      if (!reusableVisibilityEnvelope(pending.bounds, bounds, retained)) {
        this.invalidate();
        return undefined;
      }
      if (now() >= deadline) {
        return "pending";
      }
      if ("added" in pending) {
        return this.append(pending);
      }
      this.#pending = undefined;
      const band = this.source.bands[pending.band];
      band.ids = band.ids.slice(0, band.count - 1);
      band.count = band.ids.length;
      return { entered: [], exited: [pending.removed] };
    }
    if (!sameBounds(bounds, pending.bounds)) {
      this.invalidate();
      return undefined;
    }
    return this.remove(pending, deadline, now);
  }

  /** Appending at the last store rank preserves every existing rank and SVG anchor. */
  private append(pending: AppendSnapshot): VisibilityDelta {
    const { added, bounds } = pending;
    this.#pending = undefined;
    if (!intersects(added.bounds, bounds)) {
      this.#proof = pending.source;
      return { entered: [], exited: [] };
    }
    const band = this.source.bands[added.band];
    const ids = band.ids.slice(0, band.count);
    ids.push(added.id);
    this.source.enter(added);
    band.ids = ids;
    band.count = ids.length;
    return { entered: [added.id], exited: [] };
  }

  private remove(
    pending: RemovalSnapshot,
    deadline: number,
    now: () => number,
  ): VisibilityDelta | "pending" {
    while (now() < deadline) {
      const band = pending.source[pending.band];
      if (pending.index === band.count) {
        if (pending.band === "content") {
          return this.finishRemoval(pending);
        }
        pending.band = RENDER_BANDS[RENDER_BANDS.indexOf(pending.band) + 1]!;
        pending.index = 0;
        continue;
      }
      const id = band.ids[pending.index++]!;
      if (this.source.contains(id)) {
        pending[pending.band].push(id);
      } else {
        pending.exited.push(id);
      }
    }
    return "pending";
  }

  private finishRemoval(pending: RemovalSnapshot): VisibilityDelta {
    this.#pending = undefined;
    if (pending.exited.length === 0) {
      this.#proof = pending.source;
    } else {
      for (const key of RENDER_BANDS) {
        this.source.bands[key].ids = pending[key];
        this.source.bands[key].count = pending[key].length;
      }
    }
    return { entered: [], exited: pending.exited };
  }

  public memoryUsage(): number {
    const pending = this.#pending;
    return pending === undefined || !("exited" in pending)
      ? 0
      : (pending.image.length +
          pending.content.length +
          pending.highlight.length +
          pending.exited.length) *
          8;
  }

  private matches(visibility: VisibilityResult): boolean {
    const current = this.source.current();
    return RENDER_BANDS.every(
      (band) =>
        current[band].ids === visibility[band].ids &&
        current[band].count === visibility[band].count,
    );
  }
}

import type { MountedSceneElement } from "../content/mounted-element";
import type { RenderBand } from "../../../domain/commands/render-bands";
import type { SceneStorePort } from "../types";
import type { StoreOrderCursor } from "../../../domain/store/mutations/order-cursor";

export const PREVIEW_SNAPSHOT_PATH_LIMIT = 256;
/** A fixed parent budget keeps pointer feedback independent of selection fragmentation. */
export const MAX_SELECTION_RUNS = 3;
export interface SelectionRankRun {
  readonly band: RenderBand;
  readonly entries: MountedSceneElement[];
  readonly firstRank: number;
  lastRank: number;
}
export interface SelectionRunPlan {
  readonly selection: ReadonlySet<string>;
  readonly groups: readonly SelectionRankRun[];
  readonly exceptions: readonly MountedSceneElement[];
  readonly exceptionIds: readonly string[];
  readonly exceptionSnapshots: readonly string[];
  readonly snapshots: readonly string[];
  readonly members: ReadonlyMap<string, MountedSceneElement>;
  readonly ids: readonly string[];
  readonly legacyTransformSurfaces: number;
  readonly residualTransformSurfaces: number;
  readonly sharedTransformSurfaces: number;
  readonly entrants: SelectionRunEntrants;
}

/** Entrants follow the prepared prefix in both lists. Their order has no paint semantics. */
class SelectionRunEntrants {
  readonly #slots = new Map<string, number>();

  public constructor(
    private readonly members: Map<string, MountedSceneElement>,
    private readonly ids: string[],
    private readonly exceptions: string[],
  ) {}

  public has(id: string): boolean {
    return this.#slots.has(id);
  }

  public get size(): number {
    return this.#slots.size;
  }

  public add(entry: MountedSceneElement): void {
    if (!this.members.has(entry.id)) {
      this.#slots.set(entry.id, this.ids.length);
      this.ids.push(entry.id);
      this.exceptions.push(entry.id);
    }
    this.members.set(entry.id, entry);
  }

  public remove(id: string): boolean {
    const index = this.#slots.get(id);
    if (index === undefined) {
      return false;
    }
    const exceptionIndex = this.exceptions.length - (this.ids.length - index);
    const last = this.ids.pop()!;
    this.exceptions.pop();
    if (last !== id) {
      this.ids[index] = last;
      this.exceptions[exceptionIndex] = last;
      this.#slots.set(last, index);
    }
    this.#slots.delete(id);
    this.members.delete(id);
    return true;
  }
}

const PLAN_METADATA_BYTES = 128;
const MEMBER_BYTES = 48;
const REFERENCE_BYTES = 8;
const RANK_RUN_BYTES = 64;

/** Owned bookkeeping estimate; mounted records and ID strings remain borrowed. */
export function selectionRunPlanMemoryUsage(
  plan: SelectionRunPlan | undefined,
  groupsOwnEntries = false,
): number {
  if (plan === undefined) {
    return 0;
  }
  const references =
    plan.ids.length +
    plan.groups.length +
    plan.exceptions.length +
    plan.exceptionIds.length +
    plan.exceptionSnapshots.length +
    plan.snapshots.length +
    (groupsOwnEntries ? 0 : plan.members.size - plan.exceptions.length);
  return (
    PLAN_METADATA_BYTES +
    (plan.members.size + plan.entrants.size) * MEMBER_BYTES +
    references * REFERENCE_BYTES +
    plan.groups.length * RANK_RUN_BYTES
  );
}

/** Uses the existing versioned authoritative order cursor, not another rank index. */
export class SelectionRunPlanning {
  readonly #cursor: StoreOrderCursor | undefined;
  readonly #runs: SelectionRankRun[] = [];
  readonly #members = new Map<string, MountedSceneElement>();
  readonly #ids: string[] = [];
  readonly #exceptions: MountedSceneElement[] = [];
  readonly #exceptionIds: string[] = [];
  readonly #snapshots: string[] = [];
  #groups: readonly SelectionRankRun[] = [];
  #runEntries = 0;
  #surfaceSnapshots: ReadonlySet<string> | undefined;
  readonly #steps: Generator<void, SelectionRunPlan | undefined>;
  #current: SelectionRankRun | undefined;
  #unselected = true;
  #invalid = false;
  #selected = 0;
  #result: SelectionRunPlan | undefined;
  #done = false;
  #started = false;
  public constructor(
    private readonly selection: ReadonlySet<string>,
    private readonly store: SceneStorePort,
    private readonly mounted: ReadonlyMap<string, MountedSceneElement>,
    private readonly surfaceCost: (entry: MountedSceneElement) => number = (entry) =>
      entry.group === null ? entry.paths.length : 1,
    private readonly acceptsMember: (entry: MountedSceneElement) => boolean = canonicalRunMember,
  ) {
    this.#cursor = selection.size > PREVIEW_SNAPSHOT_PATH_LIMIT ? store.beginOrder?.() : undefined;
    this.#steps = this.plan();
  }
  public get done(): boolean {
    return this.#done;
  }
  public get started(): boolean {
    return this.#started;
  }
  public get result(): SelectionRunPlan | undefined {
    return this.#result;
  }
  public valid(): boolean {
    return this.#done && this.#cursor !== undefined && !this.#cursor.advance().stale;
  }
  public step(): boolean {
    if (this.#done) {
      return true;
    }
    this.#started = true;
    const next = this.#steps.next();
    if (next.done) {
      this.#done = true;
      this.#result = next.value;
      this.#runs.length = 0;
      this.#runEntries = 0;
      this.#current = undefined;
    }
    return this.#done;
  }
  public cancel(): void {
    this.#cursor?.cancel();
    this.#steps.return(undefined);
    this.#done = true;
    this.#result = undefined;
    this.#surfaceSnapshots = undefined;
  }
  public memoryUsage(groupsOwnEntries = false): number {
    if (this.#result !== undefined) {
      return selectionRunPlanMemoryUsage(this.#result, groupsOwnEntries);
    }
    return (
      PLAN_METADATA_BYTES +
      this.#members.size * MEMBER_BYTES +
      (this.#ids.length +
        this.#runEntries +
        this.#runs.length +
        this.#groups.length +
        this.#exceptions.length +
        this.#exceptionIds.length +
        this.#snapshots.length) *
        REFERENCE_BYTES +
      this.#runs.length * RANK_RUN_BYTES +
      (this.#surfaceSnapshots?.size ?? 0) * 40
    );
  }
  private *readMembers(cursor: StoreOrderCursor): Generator<void, boolean> {
    while (true) {
      const next = cursor.advance();
      if (next.stale) {
        return false;
      }
      if (next.done) {
        break;
      }
      if (next.id === undefined) {
        continue;
      }
      if (!this.selection.has(next.id)) {
        this.#unselected = true;
        yield;
        continue;
      }
      this.#selected += 1;
      const entry = this.mounted.get(next.id);
      if (entry === undefined) {
        // Never bridge an absent rank. Its root can enter later without splitting a group.
        this.#unselected = true;
        yield;
        continue;
      }
      const record = this.store.get(next.id);
      if (
        record === undefined ||
        entry.geometryVersion !== record.geometryVersion ||
        !this.acceptsMember(entry)
      ) {
        this.#invalid = true;
        yield;
        continue;
      }
      if (this.#unselected || this.#current?.band !== record.band) {
        this.#current = {
          band: record.band,
          entries: [],
          firstRank: record.rank,
          lastRank: record.rank,
        };
        this.#runs.push(this.#current);
      }
      this.#current.entries.push(entry);
      this.#runEntries += 1;
      this.#current.lastRank = record.rank;
      this.#unselected = false;
      this.#members.set(entry.id, entry);
      this.#ids.push(entry.id);
      yield;
    }
    return true;
  }
  private *measureSurfaces(
    groups: readonly SelectionRankRun[],
    snapshots: readonly string[],
  ): Generator<void, { legacyTransformSurfaces: number; residualTransformSurfaces: number }> {
    const snapshotMembers = new Set(snapshots);
    this.#surfaceSnapshots = snapshotMembers;
    let legacyTransformSurfaces = 0;
    let residualTransformSurfaces = 0;
    for (const run of groups) {
      for (const entry of run.entries) {
        const surfaces = this.surfaceCost(entry);
        if (snapshotMembers.has(entry.id)) {
          residualTransformSurfaces += surfaces;
        } else {
          legacyTransformSurfaces += surfaces;
        }
        yield;
      }
    }
    this.#surfaceSnapshots = undefined;
    return { legacyTransformSurfaces, residualTransformSurfaces };
  }
  /** Match ordinary preview priority. Visible roots can mount before lower offscreen ranks. */
  private *reserveSnapshots(): Generator<void> {
    let paths = 0;
    for (const entry of this.mounted.values()) {
      if (this.#members.has(entry.id)) {
        paths += snapshotCost(entry);
        if (paths > PREVIEW_SNAPSHOT_PATH_LIMIT) {
          break;
        }
        this.#snapshots.push(entry.id);
      }
      yield;
    }
  }
  *plan(): Generator<void, SelectionRunPlan | undefined> {
    if (this.#cursor === undefined || this.selection.size === 0) {
      return undefined;
    }
    if (!(yield* this.readMembers(this.#cursor))) {
      return undefined;
    }
    if (
      this.#invalid ||
      this.#selected !== this.selection.size ||
      this.#members.size <= PREVIEW_SNAPSHOT_PATH_LIMIT
    ) {
      return undefined;
    }
    const groups: SelectionRankRun[] = [];
    for (const run of this.#runs) {
      // Separate intervals of the same band are useful while nearby ranks are still entering.
      if (
        groups.length < MAX_SELECTION_RUNS ||
        run.entries.length > groups[groups.length - 1]!.entries.length
      ) {
        groups.push(run);
        groups.sort((left, right) => right.entries.length - left.entries.length);
        if (groups.length > MAX_SELECTION_RUNS) {
          groups.pop();
        }
      }
      yield;
    }
    groups.sort((left, right) => left.firstRank - right.firstRank);
    const exceptions = this.#exceptions,
      exceptionIds = this.#exceptionIds,
      snapshots = this.#snapshots;
    let paths = 0;
    for (const run of this.#runs) {
      if (groups.includes(run)) {
        yield;
        continue;
      }
      for (const entry of run.entries) {
        paths += snapshotCost(entry);
        if (paths > PREVIEW_SNAPSHOT_PATH_LIMIT) {
          return undefined;
        }
        exceptions.push(entry);
        exceptionIds.push(entry.id);
        yield;
      }
    }
    yield* this.reserveSnapshots();
    this.#groups = groups;
    const { legacyTransformSurfaces, residualTransformSurfaces } = yield* this.measureSurfaces(
      this.#groups,
      snapshots,
    );
    // One ink parent per contiguous interval plus the shared trace parent.
    const sharedTransformSurfaces = this.#groups.length + 1;
    if (legacyTransformSurfaces <= residualTransformSurfaces + sharedTransformSurfaces) {
      return undefined;
    }
    const members = this.#members;
    const ids = this.#ids;
    return {
      selection: this.selection,
      groups: this.#groups,
      exceptions,
      exceptionIds,
      exceptionSnapshots: exceptionIds.slice(),
      snapshots,
      members,
      ids,
      entrants: new SelectionRunEntrants(members, ids, exceptionIds),
      legacyTransformSurfaces,
      residualTransformSurfaces,
      sharedTransformSurfaces,
    };
  }
}
export function canonicalRunMember(entry: MountedSceneElement): boolean {
  return (
    entry.displayedPathParts === entry.pathParts &&
    entry.appliedPreviewTransform === null &&
    !entry.motionActive &&
    !entry.fadeActive
  );
}
function snapshotCost(entry: MountedSceneElement): number {
  const element = entry.displayedElement;
  return element.kind === "arrow"
    ? 1 +
        Number(["triangle", "diamond", "circle"].includes(element.startNode)) +
        Number(["triangle", "diamond", "circle"].includes(element.endNode))
    : 1;
}

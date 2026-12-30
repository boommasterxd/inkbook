import { type BottomHeapEntry, heapifyBottom, heapifyBottomAt } from "./max-bottom-heap";
import {
  type CellRange,
  type IndexedEntry,
  type PreparedReplacement,
  type SpatialReplacement,
} from "./index-state";
import { MAX_ATOMIC_MUTATION_WORK, assertSpatialAggregateCapacity } from "./capacity";
import { cellMembershipCount, hasSameCellMembership } from "./cell-membership";
import type { SpatialBounds } from "./bounds";
import type { SpatialEntries } from "./spatial-entries";

// Small numeric heap steps amortize clock checks; the shared scheduler still owns admission.
const HEAP_ENTRIES_PER_STEP = 32;

export const PREPARED_REPLACEMENTS = Symbol("prepared-spatial-replacements");

interface PreparedSpatialState<Id> {
  consumed: boolean;
  readonly extentHeap: BottomHeapEntry<Id>[];
  readonly generation: number;
  readonly owner: object;
  readonly replacements: readonly PreparedReplacement<Id>[];
  readonly recordVersion: number;
  shadow: SpatialEntries<Id> | undefined;
}

export type PreparedSpatialReplacements<Id> = Readonly<{
  readonly replacementCount: number;
  readonly [PREPARED_REPLACEMENTS]: PreparedSpatialState<Id>;
}>;

export interface SpatialReplacementPreparationPorts<Id> {
  readonly createReplacement: (
    current: IndexedEntry<Id>,
    bounds: SpatialBounds,
    range: CellRange,
    recordVersion: number,
    retainCellKeys: boolean,
  ) => IndexedEntry<Id>;
  readonly entries: SpatialEntries<Id>;
  readonly extentEntry: (entry: IndexedEntry<Id>) => BottomHeapEntry<Id>;
  readonly generation: number;
  readonly owner: object;
  readonly prepareRange: (bounds: SpatialBounds) => CellRange;
  readonly recordVersion: number;
}

export interface SpatialReplacementPreparationScheduler {
  readonly isCancelled?: () => boolean;
  readonly shouldYield: () => boolean;
  readonly yieldControl: () => Promise<void>;
}

interface StagedReplacement<Id> {
  readonly bounds: SpatialBounds;
  readonly current: IndexedEntry<Id>;
  readonly membershipChanged: boolean;
  readonly range: CellRange;
}

interface StagedState<Id> {
  atomicWork: number;
  readonly entries: StagedReplacement<Id>[];
  readonly ids: Set<Id>;
  memberships: number;
  overflow: number;
}

export function prepareSpatialReplacements<Id>(
  replacements: readonly SpatialReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedSpatialReplacements<Id> {
  const staged = stageReplacements(replacements, ports);
  return finishPreparation(prepareEntries(staged.entries, ports), ports);
}

export async function prepareSpatialReplacementsTimeSliced<Id>(
  replacements: readonly SpatialReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<PreparedSpatialReplacements<Id> | "cancelled"> {
  const staged = await stageReplacementsTimeSliced(replacements, ports, scheduler);
  if (staged === "cancelled") {
    return staged;
  }
  const result = await prepareEntriesTimeSliced(staged, ports, scheduler);
  if (result === "cancelled") {
    return result;
  }
  const admission = spatialMutationCheckpoint(scheduler);
  return admission === true || (admission !== false && (await admission)) ? result : "cancelled";
}

function stageReplacements<Id>(
  replacements: readonly SpatialReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
): StagedState<Id> {
  const state = createStageState(ports.entries);
  for (const replacement of replacements) {
    stageOne(replacement, state, ports);
  }
  assertStageCapacity(state, ports.recordVersion);
  return state;
}

async function stageReplacementsTimeSliced<Id>(
  replacements: readonly SpatialReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<StagedState<Id> | "cancelled"> {
  const state = createStageState(ports.entries);
  for (const replacement of replacements) {
    stageOne(replacement, state, ports);
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return "cancelled";
    }
  }
  assertStageCapacity(state, ports.recordVersion);
  return state;
}

function createStageState<Id>(entries: SpatialEntries<Id>): StagedState<Id> {
  return {
    atomicWork: 0,
    entries: [],
    ids: new Set(),
    memberships: entries.membershipCount,
    overflow: entries.overflowSlots.size,
  };
}

function stageOne<Id>(
  replacement: SpatialReplacement<Id>,
  state: StagedState<Id>,
  ports: SpatialReplacementPreparationPorts<Id>,
): void {
  if (state.ids.has(replacement.id)) {
    throw new RangeError("Spatial replacement IDs must be unique.");
  }
  state.ids.add(replacement.id);
  const current = ports.entries.get(replacement.id);
  if (current === undefined) {
    throw new Error("Spatial index does not contain the ID.");
  }
  const range = ports.prepareRange(replacement.bounds);
  const membershipChanged = !hasSameCellMembership(current, range);
  const added = cellMembershipCount(range);
  const removed = current.cellKeys.length / 2;
  state.atomicWork += 1 + (membershipChanged ? added + removed : 0);
  state.memberships += added - removed;
  state.overflow += Number(range.overflow) - Number(current.overflow);
  state.entries.push({ bounds: replacement.bounds, current, membershipChanged, range });
}

function assertStageCapacity<Id>(state: StagedState<Id>, recordVersion: number): void {
  assertSpatialAggregateCapacity(
    state.memberships,
    state.overflow,
    recordVersion,
    state.entries.length,
  );
}

function prepareEntries<Id>(
  staged: readonly StagedReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedReplacement<Id>[] {
  return staged.map((entry, index) => prepareEntry(entry, index, ports));
}

async function prepareEntriesTimeSliced<Id>(
  staged: StagedState<Id>,
  ports: SpatialReplacementPreparationPorts<Id>,
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<PreparedSpatialReplacements<Id> | "cancelled"> {
  const shadow = staged.atomicWork > MAX_ATOMIC_MUTATION_WORK ? ports.entries.fork() : undefined;
  const prepared: PreparedReplacement<Id>[] = [];
  const extentHeap: BottomHeapEntry<Id>[] = [];
  for (let index = 0; index < staged.entries.length; index += 1) {
    const entry = prepareEntry(staged.entries[index]!, index, ports);
    if (shadow === undefined) {
      prepared.push(entry);
    } else {
      shadow.replace(entry);
    }
    if (!entry.replacement.overflow) {
      extentHeap.push(ports.extentEntry(entry.replacement));
    }
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return "cancelled";
    }
  }
  shadow?.refreshOverflow();
  if (!(await prepareHeap(extentHeap, scheduler))) {
    return "cancelled";
  }
  return createPreparedPlan(prepared, extentHeap, ports, {
    count: staged.entries.length,
    shadow,
  });
}

function prepareEntry<Id>(
  staged: StagedReplacement<Id>,
  index: number,
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedReplacement<Id> {
  return {
    current: staged.current,
    membershipChanged: staged.membershipChanged,
    replacement: ports.createReplacement(
      staged.current,
      staged.bounds,
      staged.range,
      ports.recordVersion + index + 1,
      !staged.membershipChanged,
    ),
  };
}

function finishPreparation<Id>(
  prepared: readonly PreparedReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedSpatialReplacements<Id> {
  const extentHeap: BottomHeapEntry<Id>[] = [];
  for (const { replacement } of prepared) {
    if (!replacement.overflow) {
      extentHeap.push(ports.extentEntry(replacement));
    }
  }
  heapifyBottom(extentHeap);
  return createPreparedPlan(prepared, extentHeap, ports);
}

async function prepareHeap<Id>(
  extentHeap: BottomHeapEntry<Id>[],
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<boolean> {
  for (let end = Math.floor(extentHeap.length / 2) - 1; end >= 0; end -= HEAP_ENTRIES_PER_STEP) {
    const start = Math.max(0, end - HEAP_ENTRIES_PER_STEP + 1);
    for (let index = end; index >= start; index -= 1) {
      heapifyBottomAt(extentHeap, index);
    }
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return false;
    }
  }
  return true;
}

function createPreparedPlan<Id>(
  prepared: readonly PreparedReplacement<Id>[],
  extentHeap: BottomHeapEntry<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
  { count, shadow }: { count: number; shadow: SpatialEntries<Id> | undefined } = {
    count: prepared.length,
    shadow: undefined,
  },
): PreparedSpatialReplacements<Id> {
  const state: PreparedSpatialState<Id> = {
    consumed: false,
    extentHeap,
    generation: ports.generation,
    owner: ports.owner,
    replacements: prepared,
    recordVersion: ports.recordVersion + count,
    shadow,
  };
  return Object.freeze({ replacementCount: count, [PREPARED_REPLACEMENTS]: state });
}

export function spatialMutationCheckpoint(
  scheduler: SpatialReplacementPreparationScheduler,
): boolean | Promise<boolean> {
  if (scheduler.isCancelled?.() ?? false) {
    return false;
  }
  if (!scheduler.shouldYield()) {
    return true;
  }
  return scheduler.yieldControl().then(() => !(scheduler.isCancelled?.() ?? false));
}

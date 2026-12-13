import { type BottomHeapEntry, heapifyBottom, heapifyBottomAt } from "./max-bottom-heap";
import {
  type CellRange,
  type IndexedEntry,
  PREPARED_REPLACEMENTS,
  type PreparedReplacement,
  type PreparedSpatialReplacements,
  type PreparedSpatialState,
  type SpatialReplacement,
} from "./index-state";
import { cellMembershipCount, hasSameCellMembership } from "./cell-membership";
import type { SpatialBounds } from "./bounds";
import { assertSpatialAggregateCapacity } from "./capacity";

// Small numeric heap steps amortize clock checks; the shared scheduler still owns admission.
const HEAP_ENTRIES_PER_STEP = 32;

export interface SpatialReplacementPreparationPorts<Id> {
  readonly createReplacement: (
    current: IndexedEntry<Id>,
    bounds: SpatialBounds,
    range: CellRange,
    recordVersion: number,
    retainCellKeys: boolean,
  ) => IndexedEntry<Id>;
  readonly currentMemberships: number;
  readonly currentOverflow: number;
  readonly extentEntry: (entry: IndexedEntry<Id>) => BottomHeapEntry<Id>;
  readonly generation: number;
  readonly getCurrent: (id: Id) => IndexedEntry<Id> | undefined;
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
  readonly range: CellRange;
}

interface StagedState<Id> {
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
  const prepared = await prepareEntriesTimeSliced(staged.entries, ports, scheduler);
  if (prepared === "cancelled") {
    return prepared;
  }
  const result = await finishPreparationTimeSliced(prepared, ports, scheduler);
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
  const state = createStageState<Id>(ports.currentMemberships, ports.currentOverflow);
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
  const state = createStageState<Id>(ports.currentMemberships, ports.currentOverflow);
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

function createStageState<Id>(memberships: number, overflow: number): StagedState<Id> {
  return { entries: [], ids: new Set(), memberships, overflow };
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
  const current = ports.getCurrent(replacement.id);
  if (current === undefined) {
    throw new Error("Spatial index does not contain the ID.");
  }
  const range = ports.prepareRange(replacement.bounds);
  state.memberships += cellMembershipCount(range) - current.cellKeys.length / 2;
  state.overflow += Number(range.overflow) - Number(current.overflow);
  state.entries.push({ bounds: replacement.bounds, current, range });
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
  staged: readonly StagedReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<PreparedReplacement<Id>[] | "cancelled"> {
  const prepared: PreparedReplacement<Id>[] = [];
  for (let index = 0; index < staged.length; index += 1) {
    prepared.push(prepareEntry(staged[index]!, index, ports));
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return "cancelled";
    }
  }
  return prepared;
}

function prepareEntry<Id>(
  staged: StagedReplacement<Id>,
  index: number,
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedReplacement<Id> {
  const membershipChanged = !hasSameCellMembership(staged.current, staged.range);
  return {
    current: staged.current,
    membershipChanged,
    range: staged.range,
    replacement: ports.createReplacement(
      staged.current,
      staged.bounds,
      staged.range,
      ports.recordVersion + index + 1,
      !membershipChanged,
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

async function finishPreparationTimeSliced<Id>(
  prepared: readonly PreparedReplacement<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
  scheduler: SpatialReplacementPreparationScheduler,
): Promise<PreparedSpatialReplacements<Id> | "cancelled"> {
  const extentHeap: BottomHeapEntry<Id>[] = [];
  for (let start = 0; start < prepared.length; start += HEAP_ENTRIES_PER_STEP) {
    const end = Math.min(prepared.length, start + HEAP_ENTRIES_PER_STEP);
    for (let index = start; index < end; index += 1) {
      const { replacement } = prepared[index]!;
      if (!replacement.overflow) {
        extentHeap.push(ports.extentEntry(replacement));
      }
    }
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return "cancelled";
    }
  }
  for (let end = Math.floor(extentHeap.length / 2) - 1; end >= 0; end -= HEAP_ENTRIES_PER_STEP) {
    const start = Math.max(0, end - HEAP_ENTRIES_PER_STEP + 1);
    for (let index = end; index >= start; index -= 1) {
      heapifyBottomAt(extentHeap, index);
    }
    const continuation = spatialMutationCheckpoint(scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
    if (continuation === false || (continuation !== true && !(await continuation))) {
      return "cancelled";
    }
  }
  return createPreparedPlan(prepared, extentHeap, ports);
}

function createPreparedPlan<Id>(
  prepared: readonly PreparedReplacement<Id>[],
  extentHeap: BottomHeapEntry<Id>[],
  ports: SpatialReplacementPreparationPorts<Id>,
): PreparedSpatialReplacements<Id> {
  const state: PreparedSpatialState<Id> = {
    consumed: false,
    extentHeap,
    generation: ports.generation,
    owner: ports.owner,
    replacements: prepared,
    recordVersion: ports.recordVersion + prepared.length,
  };
  return Object.freeze({ replacementCount: prepared.length, [PREPARED_REPLACEMENTS]: state });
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

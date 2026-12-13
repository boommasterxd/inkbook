import type { DocumentCapacity, DocumentCapacityPatch } from "../records/document-capacity";
import type { ElementMutationPlan, MutationSource } from "./element-mutation-types";
import type { ElementRecord, EndpointReference, StoreDelta, StoreSliceScheduler } from "../types";
import {
  addConnectionReferences,
  assertResolvedConnections,
  isConnectable,
  removeConnectionReferences,
} from "../records/connections";
import { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import type { PreparedSpatialMutation } from "../../spatial/mutation-preparation";

export async function buildDerivedState(
  source: MutationSource,
  records: ReadonlyMap<string, ElementRecord | null>,
  delta: StoreDelta,
  scheduler: StoreSliceScheduler,
  ownedRecords?: ReadonlyMap<string, ElementRecord>,
): Promise<
  { capacityPatch: DocumentCapacityPatch; indexPatch: PreparedSpatialMutation } | "cancelled"
> {
  const work = new MutationPreparationScheduler(scheduler);
  const removed: string[] = [];
  const inserted: Array<{ id: string; bounds: ElementRecord["bounds"] }> = [];
  let hasPrevious = false;
  let hasNext = false;
  const lookup = (id: string) =>
    (records.has(id) ? records.get(id) : source.records.get(id))?.element;
  for (const change of delta.changes) {
    // oxlint-disable-next-line no-await-in-loop -- Admit the next delta before producing its spatial and connection changes.
    if (!(work.checkpoint() || (await work.resume()))) {
      return "cancelled";
    }
    if (change.before === change.after) {
      continue;
    }
    if (change.after !== null) {
      hasNext = true;
      assertAffectedConnections(change.id, change.after, source, records, lookup, ownedRecords);
      if (change.before === null || change.domains.includes("geometry")) {
        inserted.push({ id: change.id, bounds: change.after.bounds });
      }
    }
    if (change.before !== null) {
      hasPrevious = true;
      if (change.after === null || change.domains.includes("geometry")) {
        removed.push(change.id);
      }
    }
  }
  const capacity = await source.capacity.prepareTimeSliced(
    hasPrevious ? mutationCapacityRecords(delta, "before") : [],
    hasNext ? mutationCapacityRecords(delta, "after") : [],
    scheduler,
  );
  if (capacity === "cancelled" || scheduler.isCancelled?.()) {
    return "cancelled";
  }
  const indexPatch = await source.index.prepareMutationTimeSliced(removed, inserted, scheduler);
  if (indexPatch === "cancelled" || scheduler.isCancelled?.()) {
    return "cancelled";
  }
  return {
    capacityPatch: capacity.patch,
    indexPatch,
  };
}

/** Capacity keeps its removal-before-insertion semantics without staging record arrays. */
function* mutationCapacityRecords(
  delta: StoreDelta,
  direction: "before" | "after",
): Generator<ElementRecord | null> {
  for (const change of delta.changes) {
    // Null slots preserve shared-budget admission for absent and order-only records.
    yield change.before === change.after ? null : change[direction];
  }
}

function assertAffectedConnections(
  id: string,
  after: ElementRecord,
  source: MutationSource,
  records: ReadonlyMap<string, ElementRecord | null>,
  lookup: (id: string) => ElementRecord["element"] | undefined,
  ownedRecords?: ReadonlyMap<string, ElementRecord>,
): void {
  assertUnverifiedConnections(after, lookup, ownedRecords);
  for (const { linearId } of source.reverseConnections.get(id) ?? []) {
    const dependent = records.has(linearId) ? records.get(linearId) : source.records.get(linearId);
    if (dependent != null) {
      assertUnverifiedConnections(dependent, lookup, ownedRecords);
    }
  }
}

function assertUnverifiedConnections(
  record: ElementRecord,
  lookup: (id: string) => ElementRecord["element"] | undefined,
  ownedRecords: ReadonlyMap<string, ElementRecord> | undefined,
): void {
  const { element } = record;
  if (!isConnectable(element)) {
    return;
  }
  // Collection already checked this exact immutable destination against the
  // final membership. Record preparation only wraps it with current versions.
  if (ownedRecords?.get(element.id)?.element !== element) {
    assertResolvedConnections(element, lookup);
  }
}

export function commitMutationDerivedState(
  capacity: DocumentCapacity,
  reverseConnections: Map<string, EndpointReference[]>,
  plan: ElementMutationPlan,
): void {
  plan.indexPatch.commit();
  capacity.commit(plan.capacityPatch);
  for (const { before, after } of plan.delta.changes) {
    if (before === after) {
      continue;
    }
    if (before !== null) {
      removeConnectionReferences(reverseConnections, before.element);
    }
    if (after !== null) {
      addConnectionReferences(reverseConnections, after.element);
    }
  }
}

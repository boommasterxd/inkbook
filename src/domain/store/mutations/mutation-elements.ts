import type { ElementRecord, EndpointReference } from "../types";
import {
  assertResolvedConnections,
  isConnectable,
  prepareConnectionDetachments,
  resolveConnections,
} from "../records/connections";
import type { InkElementV1 } from "../../schema/public";
import type { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import { assertReplacementIdentity } from "../records/replacement-validation";
import { prepareRuntimeElement } from "../records/runtime-element-preparation";
import { requireElementRecord } from "../records/record-access";

interface MutationElementSource {
  readonly records: ReadonlyMap<string, ElementRecord>;
  readonly reverseConnections: ReadonlyMap<string, readonly EndpointReference[]>;
}

export async function collectDesiredElements(
  source: MutationElementSource,
  elements: readonly InkElementV1[],
  removeIds: ReadonlySet<string>,
  scheduler: MutationPreparationScheduler,
  ownedRecords?: ReadonlyMap<string, ElementRecord>,
  retainedReplay = false,
): Promise<{ desired: Map<string, InkElementV1>; explicit: InkElementV1[] } | "cancelled"> {
  const desired = await collectConnectionDetachments(source, removeIds, scheduler);
  if (desired === "cancelled") {
    return desired;
  }
  const explicit: InkElementV1[] = [];
  for (const input of elements) {
    // oxlint-disable-next-line no-await-in-loop -- Check the shared deadline before staging the next requested element.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    const current = source.records.get(input.id);
    const owned = ownedRecords?.get(input.id);
    const pendingElement =
      owned?.element === input ? input : prepareRuntimeElement(input, current, owned, scheduler);
    // oxlint-disable-next-line no-await-in-loop -- Finish staging this element before verifying identity and duplicate IDs.
    const element = pendingElement instanceof Promise ? await pendingElement : pendingElement;
    if (element === "cancelled") {
      return element;
    }
    if (desired.has(element.id) && !removeIds.has(element.id) && owned?.element !== element) {
      throw new RangeError(`Duplicate mutation element ID: ${element.id}`);
    }
    if (removeIds.has(element.id)) {
      throw new RangeError(`Mutation cannot remove and set: ${element.id}`);
    }
    if (current !== undefined) {
      assertReplacementIdentity(current.element, element);
    }
    desired.set(element.id, element);
    if (!retainedReplay) {
      explicit.push(element);
    }
  }
  if (
    (await resolveDesiredConnections(
      source,
      desired,
      removeIds,
      scheduler,
      ownedRecords,
      retainedReplay,
    )) === "cancelled"
  ) {
    return "cancelled";
  }
  return { desired, explicit };
}

async function resolveDesiredConnections(
  source: MutationElementSource,
  desired: Map<string, InkElementV1>,
  removeIds: ReadonlySet<string>,
  scheduler: MutationPreparationScheduler,
  ownedRecords?: ReadonlyMap<string, ElementRecord>,
  retainedReplay = false,
): Promise<void | "cancelled"> {
  const lookup = (id: string) =>
    removeIds.has(id) ? undefined : (desired.get(id) ?? source.records.get(id)?.element);
  let membershipMatches = desired.size === ownedRecords?.size;
  for (const [id, element] of desired) {
    // oxlint-disable-next-line no-await-in-loop -- Resolve the next connection against the current staged map only after admission.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    if (isConnectable(element)) {
      if (ownedRecords?.get(id)?.element === element) {
        assertResolvedConnections(element, lookup);
      } else {
        desired.set(id, resolveConnections(element, lookup));
      }
    }
    if (retainedReplay) {
      membershipMatches &&= element === ownedRecords?.get(id)?.element;
    }
  }
  // The private replay producer supplies every retained destination and only
  // source-only removals. The same connection pass also sees extra detachments.
  if (retainedReplay && !membershipMatches) {
    throw new RangeError("Retained history resulting membership no longer matches.");
  }
  return undefined;
}

export async function buildIdSet(
  ids: readonly string[],
  scheduler: MutationPreparationScheduler,
): Promise<Set<string> | "cancelled"> {
  const result = new Set<string>();
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each ID before accumulating the set in input order.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    result.add(id);
  }
  return result;
}

async function collectConnectionDetachments(
  source: MutationElementSource,
  removeIds: ReadonlySet<string>,
  scheduler: MutationPreparationScheduler,
): Promise<Map<string, InkElementV1> | "cancelled"> {
  const detached = new Map<string, InkElementV1>();
  if (source.reverseConnections.size === 0) {
    return detached;
  }
  for (const targetId of removeIds) {
    // oxlint-disable-next-line no-await-in-loop -- Process each removed target after admission against the latest staged detachments.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    if (!source.reverseConnections.has(targetId)) {
      continue;
    }
    const additions = prepareConnectionDetachments(
      new Set([targetId]),
      source.reverseConnections,
      (id) => detached.get(id) ?? requireElementRecord(source.records, id).element,
      () => undefined,
    );
    for (const [id, element] of additions) {
      if (!removeIds.has(id)) {
        detached.set(id, element);
      }
    }
  }
  return detached;
}

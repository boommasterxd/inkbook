import type {
  AppliedElementMutation,
  DeltaDomain,
  ElementMutation,
  ElementRank,
  ElementRecord,
  StoreDelta,
  StoreSliceScheduler,
} from "../types";
import type { ElementMutationPlan, MutationSource } from "./element-mutation-types";
import {
  type MutationOrder,
  mutationAffectedIds,
  mutationOrderPreserved,
  prepareMutationOrder,
} from "./mutation-order";
import {
  type OwnedMutationReplay,
  ownedHistoryPayloadBytes,
  prepareOwnedMutationHistory,
  restoreOwnedRecordSteps,
} from "./owned-mutation-history";
import {
  assignRecordVersions,
  createOwnedInitialRecordSteps,
  createOwnedReplacementRecordSteps,
  nextRecordVersion,
} from "../records/record-factory";
import { buildIdSet, collectDesiredElements } from "./mutation-elements";
import {
  classifyReplacementSteps,
  elementsEqualSteps,
  hasConnections,
} from "../records/element-comparison";
import type { InkElementV1 } from "../../schema/public";
import { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import { RENDER_BANDS } from "../../commands/render-bands";
import type { RenderBand } from "../../commands/render-bands";
import type { StoreBands } from "./band-snapshots";
import { buildDerivedState } from "./mutation-derived-state";
import { isAnchorTarget } from "../records/connections";
import { prepareMutationHistory } from "./mutation-history";
import { requireElementRecord } from "../records/record-access";
import { resolveHistoryReplay } from "./owned-history-replay";

interface MutationProof {
  readonly trustedRemoval?: boolean;
  readonly ownedReplay?: OwnedMutationReplay;
  readonly trustedOrder?: MutationOrder;
  readonly retainedOnly?: boolean;
}

export async function planElementMutation(
  source: MutationSource,
  direction: ElementMutation,
  sourceScheduler: StoreSliceScheduler,
  replay?: AppliedElementMutation,
  proof: MutationProof = {},
): Promise<ElementMutationPlan | "cancelled" | null> {
  const { trustedRemoval, ownedReplay, trustedOrder, retainedOnly } = normalizeProof(proof);
  const scheduler = new MutationPreparationScheduler(sourceScheduler);
  const { requested, records: ownedRecords } = resolveHistoryReplay(direction, replay, ownedReplay);
  const sourceRanks = source.ranks ?? (await buildRanks(source.bands, scheduler));
  if (sourceRanks === "cancelled") {
    return sourceRanks;
  }
  const removeIds = await buildIdSet(requested.removeIds ?? [], scheduler);
  if (removeIds === "cancelled") {
    return removeIds;
  }
  const collected = await collectDesiredElements(
    source,
    requested.elements ?? [],
    removeIds,
    scheduler,
    ownedRecords,
    ownedReplay?.retainedMutation !== undefined,
  );
  if (collected === "cancelled") {
    return collected;
  }
  const { desired, explicit } = collected;
  const records = await buildRecords(source, desired, removeIds, scheduler, ownedRecords);
  if (records === "cancelled") {
    return records;
  }
  const order = await prepareMutationOrder(source, requested, records, sourceRanks, scheduler, {
    trustedRemoval,
    ownedReplay,
    ownedRecords,
    removeIds,
    trustedOrder,
  });
  if (order === "cancelled") {
    return order;
  }
  const delta = await buildDelta(source, sourceRanks, records, order, scheduler);
  if (delta === "cancelled" || delta === null) {
    return delta;
  }
  const derived = await buildDerivedState(
    source,
    records,
    delta,
    sourceScheduler,
    retainedConnectionProof(ownedReplay, ownedRecords),
  );
  if (derived === "cancelled") {
    return derived;
  }
  const ownedHistory = await prepareOwnedMutationHistory(
    delta,
    scheduler,
    ownedReplay?.history,
    replay !== undefined,
    order.relativeOrderPreserved,
  );
  if (ownedHistory === "cancelled") {
    return ownedHistory;
  }
  const applied = await prepareMutationHistory(
    {
      requested:
        ownedReplay?.retainedMutation !== undefined
          ? requested
          : historyDirection(requested, order.bands, explicit, removeIds, trustedRemoval),
      source,
      desired,
      removeIds,
      ownedPayloadBytes: ownedHistoryPayloadBytes(ownedHistory),
      dirtyBands: order.dirtyBands,
      retainedReplay: ownedReplay?.retainedMutation !== undefined,
      retainedOnly,
    },
    scheduler,
    replay,
    trustedRemoval,
  );
  return applied === "cancelled"
    ? applied
    : {
        applied,
        ...derived,
        bands: order.bands,
        delta,
        ranks: order.ranks,
        ranksComplete: order.ranksComplete === true,
        records,
        ownedHistory,
        requested: direction,
      };
}

function normalizeProof(proof: MutationProof) {
  return {
    trustedRemoval: proof.trustedRemoval ?? false,
    ownedReplay: proof.ownedReplay,
    trustedOrder: proof.trustedOrder,
    retainedOnly: proof.retainedOnly ?? false,
  };
}

function historyDirection(
  requested: ElementMutation,
  bands: StoreBands,
  elements: readonly InkElementV1[],
  removeIds: ReadonlySet<string>,
  trustedRemoval: boolean,
): ElementMutation {
  return trustedRemoval ? requested : { bands, elements, removeIds: [...removeIds] };
}

function retainedConnectionProof(
  replay: OwnedMutationReplay | undefined,
  records: ReadonlyMap<string, ElementRecord> | undefined,
): ReadonlyMap<string, ElementRecord> | undefined {
  return replay?.retainedMutation === undefined ? undefined : records;
}

async function buildRecords(
  source: MutationSource,
  desired: ReadonlyMap<string, InkElementV1>,
  removeIds: ReadonlySet<string>,
  scheduler: MutationPreparationScheduler,
  ownedRecords?: ReadonlyMap<string, ElementRecord>,
): Promise<Map<string, ElementRecord | null> | "cancelled"> {
  const records = new Map<string, ElementRecord | null>();
  for (const id of removeIds) {
    // oxlint-disable-next-line no-await-in-loop -- Admit each removal before recording it in the mutation map.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    requireElementRecord(source.records, id);
    records.set(id, null);
  }
  const versions = await mutationVersions(source, desired, scheduler);
  if (versions === "cancelled") {
    return versions;
  }
  for (const [id, element] of desired) {
    const current = source.records.get(id);
    const pendingRecord = scheduler.run(
      buildRecord(element, current, ownedRecords?.get(id), versions),
    );
    // oxlint-disable-next-line no-await-in-loop -- Finish the pending record before updating the ordered mutation map.
    const record = pendingRecord instanceof Promise ? await pendingRecord : pendingRecord;
    if (record === "cancelled") {
      return record;
    }
    if (record !== current) {
      records.set(id, record);
    }
  }
  return records;
}

async function mutationVersions(
  source: MutationSource,
  desired: ReadonlyMap<string, InkElementV1>,
  scheduler: MutationPreparationScheduler,
): Promise<{ geometryVersion: number; paintVersion: number } | "cancelled"> {
  let changesGeometry = false;
  let changesPaint = false;
  for (const [id, element] of desired) {
    const current = source.records.get(id);
    // oxlint-disable-next-line no-await-in-loop -- Admit the next record before checking its version domains.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    if (current === undefined) {
      changesGeometry = true;
      changesPaint = true;
    } else {
      const pendingDomains = scheduler.run(classifyReplacementSteps(current.element, element));
      // oxlint-disable-next-line no-await-in-loop -- Finish domain classification before updating the shared version flags.
      const domains = pendingDomains instanceof Promise ? await pendingDomains : pendingDomains;
      if (domains === "cancelled") {
        return domains;
      }
      changesGeometry ||= domains.includes("geometry");
      changesPaint ||= domains.includes("paint");
    }
  }
  const geometryVersion = changesGeometry
    ? nextRecordVersion(source.geometryVersion, "geometryVersion")
    : source.geometryVersion;
  const paintVersion = changesPaint
    ? nextRecordVersion(source.paintVersion, "paintVersion")
    : source.paintVersion;
  return { geometryVersion, paintVersion };
}

function* buildRecord(
  element: InkElementV1,
  current: ElementRecord | undefined,
  owned: ElementRecord | undefined,
  versions: Readonly<{ geometryVersion: number; paintVersion: number }>,
): Generator<void, ElementRecord> {
  const restored = yield* restoreOwnedRecordSteps(element, current, owned, versions);
  if (restored !== undefined) {
    return restored;
  }
  if (current === undefined) {
    const initial = yield* createOwnedInitialRecordSteps(element);
    return assignRecordVersions(initial, versions.geometryVersion, versions.paintVersion);
  }
  if (yield* elementsEqualSteps(current.element, element)) {
    return current;
  }
  const domains = yield* classifyReplacementSteps(current.element, element);
  return yield* createOwnedReplacementRecordSteps(
    element,
    current,
    domains.includes("geometry") ? versions.geometryVersion : current.geometryVersion,
    domains.includes("paint") ? versions.paintVersion : current.paintVersion,
  );
}

async function buildRanks(
  bands: Readonly<Record<RenderBand, readonly string[]>>,
  scheduler: MutationPreparationScheduler,
): Promise<Map<string, ElementRank> | "cancelled"> {
  const ranks = new Map<string, ElementRank>();
  for (const band of RENDER_BANDS) {
    for (let rank = 0; rank < bands[band].length; rank += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Admit each ID before recording its position in the rank map.
      if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
        return "cancelled";
      }
      ranks.set(bands[band][rank]!, { band, rank });
    }
  }
  return ranks;
}

async function buildDelta(
  source: MutationSource,
  sourceRanks: ReadonlyMap<string, ElementRank>,
  records: ReadonlyMap<string, ElementRecord | null>,
  order: MutationOrder,
  scheduler: MutationPreparationScheduler,
): Promise<StoreDelta | "cancelled" | null> {
  const changes: Array<StoreDelta["changes"][number]> = [];
  let { geometryVersion } = source;
  let { paintVersion } = source;
  for (const id of mutationAffectedIds(records, order)) {
    // oxlint-disable-next-line no-await-in-loop -- Admit the next affected ID before computing its delta entry.
    if (!(scheduler.checkpoint() || (await scheduler.resume()))) {
      return "cancelled";
    }
    if (id === null) {
      continue;
    }
    const before = source.records.get(id) ?? null;
    const after = records.has(id) ? (records.get(id) ?? null) : before;
    const pendingDomains =
      before === null || after === null
        ? membershipDomains(before, after)
        : scheduler.run(
            mutationDomains(
              before,
              after,
              sourceRanks.get(id),
              order.ranks.get(id) ?? sourceRanks.get(id),
              mutationOrderPreserved(order, sourceRanks, id),
            ),
          );
    // oxlint-disable-next-line no-await-in-loop -- Finish deriving the domains before publishing the next ordered delta entry.
    const domains = pendingDomains instanceof Promise ? await pendingDomains : pendingDomains;
    if (domains === "cancelled") {
      return domains;
    }
    if (domains.length === 0) {
      continue;
    }
    if (after !== null) {
      geometryVersion = Math.max(geometryVersion, after.geometryVersion);
      paintVersion = Math.max(paintVersion, after.paintVersion);
    }
    changes.push(Object.freeze({ after, before, domains: Object.freeze(domains), id }));
  }
  if (changes.length === 0) {
    return null;
  }
  return Object.freeze({
    changes: Object.freeze(changes),
    dirtyBands: Object.freeze(order.dirtyBands),
    geometryVersion,
    paintVersion,
  });
}

/** Membership changes need neither rank comparisons nor a cooperative producer. */
function membershipDomains(
  before: ElementRecord | null,
  after: ElementRecord | null,
): DeltaDomain[] {
  if (before === null && after !== null) {
    const domains: DeltaDomain[] = ["geometry", "paint", "order", "visibility"];
    if (hasConnections(after.element)) {
      domains.push("connection");
    }
    return domains;
  }
  if (before !== null && after === null) {
    const domains: DeltaDomain[] = ["order", "visibility"];
    if (hasConnections(before.element) || isAnchorTarget(before.element)) {
      domains.push("connection");
    }
    return domains;
  }
  return [];
}

function* mutationDomains(
  before: ElementRecord,
  after: ElementRecord,
  previousRank: ElementRank | undefined,
  nextRank: ElementRank | undefined,
  relativeOrderPreserved: boolean,
): Generator<void, DeltaDomain[]> {
  if (nextRank === undefined) {
    return [];
  }
  const domains =
    before === after ? [] : yield* classifyReplacementSteps(before.element, after.element);
  if (
    previousRank?.band !== nextRank.band ||
    (!relativeOrderPreserved && previousRank.rank !== nextRank.rank)
  ) {
    domains.push("order");
  }
  return domains;
}

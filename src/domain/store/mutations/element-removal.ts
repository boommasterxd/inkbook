import type {
  DeltaDomain,
  ElementRank,
  ElementRecord,
  EndpointReference,
  StoreDelta,
} from "../types";
import { type StoreBands, mutableBand } from "./band-snapshots";
import {
  addConnectionReferences,
  isAnchorTarget,
  prepareConnectionDetachments,
  removeConnectionReferences,
} from "../records/connections";

import {
  assertOverflowCapacity,
  createReplacementRecord,
  isOverflowBounds,
  nextRecordVersion,
} from "../records/record-factory";
import { DeltaBuilder } from "../delta-builder";
import { DocumentCapacity } from "../records/document-capacity";
import type { MutableStoreInstrumentation } from "../instrumentation";
import { RENDER_BANDS } from "../../commands/render-bands";
import type { RenderBand } from "../../commands/render-bands";
import type { UniformSpatialIndex } from "../../spatial/index";
import { hasConnections } from "../records/element-comparison";
import { normalizeIdInput } from "../records/input-normalization";
import { requireElementRecord } from "../records/record-access";

interface RemovalState {
  readonly bands: StoreBands;
  readonly capacity: DocumentCapacity;
  readonly geometryVersion: number;
  readonly instrumentation: MutableStoreInstrumentation;
  readonly overflowCount: number;
  readonly paintVersion: number;
  readonly ranks: Map<string, ElementRank>;
  readonly records: Map<string, ElementRecord>;
  readonly reverseConnections: Map<string, EndpointReference[]>;
  readonly spatialIndex: UniformSpatialIndex<string>;
}

export interface RemovalResult {
  readonly delta: StoreDelta;
  readonly geometryVersion: number;
  readonly overflowDelta: number;
}

export function removeElements(
  state: RemovalState,
  values: ReadonlySet<string> | readonly string[],
): RemovalResult | null {
  const removedIds = new Set([...normalizeIdInput(values)].filter((id) => state.records.has(id)));
  if (removedIds.size === 0) {
    return null;
  }
  const detached = prepareConnectionDetachments(
    removedIds,
    state.reverseConnections,
    (id) => requireElementRecord(state.records, id).element,
    () => {
      state.instrumentation.reverseDependencyVisits += 1;
    },
  );
  const geometryVersion =
    detached.size === 0
      ? state.geometryVersion
      : nextRecordVersion(state.geometryVersion, "geometryVersion");
  const detachedRecords = [...detached].map(([id, element]) => {
    const current = requireElementRecord(state.records, id);
    return createReplacementRecord(element, current, geometryVersion, current.paintVersion);
  });
  assertOverflowCapacity(
    state.overflowCount,
    detachedRecords.map((record) => requireElementRecord(state.records, record.element.id)),
    detachedRecords,
    [...removedIds].map((id) => requireElementRecord(state.records, id)),
  );
  const removedRecords = [...removedIds].map((id) => requireElementRecord(state.records, id));
  const detachedPrevious = detachedRecords.map((record) =>
    requireElementRecord(state.records, record.element.id),
  );
  const capacityPatch = state.capacity.prepare(
    [...detachedPrevious, ...removedRecords],
    detachedRecords,
  );
  const indexPatch = state.spatialIndex.prepareReplacements(
    detachedRecords.map(({ bounds, element }) => ({ bounds, id: element.id })),
  );
  state.capacity.commit(capacityPatch);
  state.spatialIndex.commitPreparedReplacements(indexPatch);
  const delta = new DeltaBuilder();
  let overflowDelta = 0;
  for (const record of detachedRecords) {
    const current = requireElementRecord(state.records, record.element.id);
    replaceRecord(state, current, record);
    overflowDelta +=
      Number(isOverflowBounds(record.bounds)) - Number(isOverflowBounds(current.bounds));
    delta.add(record.element.id, current, record, ["geometry", "connection"]);
  }
  for (const id of removedIds) {
    overflowDelta += removeRecord(state, id, delta);
  }
  removeBandIds(state, removedIds, delta);
  return {
    delta: delta.build(geometryVersion, state.paintVersion)!,
    geometryVersion,
    overflowDelta,
  };
}

function replaceRecord(
  state: RemovalState,
  current: ElementRecord,
  replacement: ElementRecord,
): void {
  removeConnectionReferences(state.reverseConnections, current.element);
  state.records.set(replacement.element.id, replacement);
  addConnectionReferences(state.reverseConnections, replacement.element);
  state.instrumentation.recordReplacements += 1;
}

function removeRecord(state: RemovalState, id: string, delta: DeltaBuilder): number {
  const current = requireElementRecord(state.records, id);
  removeConnectionReferences(state.reverseConnections, current.element);
  state.reverseConnections.delete(id);
  state.records.delete(id);
  state.spatialIndex.remove(id);
  const domains: DeltaDomain[] = ["order", "visibility"];
  if (hasConnections(current.element) || isAnchorTarget(current.element)) {
    domains.push("connection");
  }
  delta.add(id, current, null, domains);
  return -Number(isOverflowBounds(current.bounds));
}

function removeBandIds(
  state: RemovalState,
  removedIds: ReadonlySet<string>,
  delta: DeltaBuilder,
): void {
  for (const band of RENDER_BANDS) {
    const ranks = [...removedIds]
      .map((id) => state.ranks.get(id))
      .filter((rank): rank is ElementRank => rank?.band === band)
      .map(({ rank }) => rank);
    ranks.sort((left, right) => right - left);
    if (ranks.length === 0) {
      continue;
    }
    const firstChanged = ranks[ranks.length - 1]!;
    const ids = mutableBand(state.bands, band);
    for (const rank of ranks) {
      ids.splice(rank, 1);
    }
    for (const id of removedIds) {
      if (state.ranks.get(id)?.band === band) {
        state.ranks.delete(id);
      }
    }
    delta.dirtyBand(band);
    refreshRanks(state, band, firstChanged);
  }
}

function refreshRanks(state: RemovalState, band: RenderBand, start: number): void {
  for (let rank = start; rank < state.bands[band].length; rank += 1) {
    const id = state.bands[band][rank]!;
    const previous = state.ranks.get(id);
    if (previous?.rank === rank) {
      continue;
    }
    if (previous === undefined) {
      state.ranks.set(id, { band, rank });
    } else {
      previous.band = band;
      previous.rank = rank;
    }
  }
}

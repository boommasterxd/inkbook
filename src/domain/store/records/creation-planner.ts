import type {
  CreateOptions,
  DeltaDomain,
  ElementRank,
  ElementRecord,
  EndpointReference,
  ImmutableInkElement,
} from "../types";
import { type StoreBands, mutableBand } from "../mutations/band-snapshots";
import {
  addConnectionReferences,
  assertResolvedConnections,
  isConnectable,
  resolveConnections,
} from "./connections";
import { assignRecordVersions, createInitialRecord, nextRecordVersion } from "./record-factory";
import { DeltaBuilder } from "../delta-builder";
import type { DocumentCapacity } from "./document-capacity";
import type { ElementStoreOrdering } from "../mutations/order-operations";
import type { InkElementV1 } from "../../schema/public";
import type { UniformSpatialIndex } from "../../spatial/index";
import { assertValidElement } from "./replacement-validation";
import { hasConnections } from "./element-comparison";
import { preparedInsertionBounds } from "../mutations/prepared-insertion-element";
import { renderBandOf } from "../../commands/render-bands";

interface CreationPlannerPorts {
  readonly getExisting: (id: string) => ImmutableInkElement | undefined;
  readonly hasExisting: (id: string) => boolean;
}

function prepareCreatedRecords(
  elements: readonly InkElementV1[],
  ports: CreationPlannerPorts,
): ElementRecord[] {
  const staged = new Map<string, InkElementV1>();
  for (const element of elements) {
    if (preparedInsertionBounds(element) === undefined || element.kind !== "stroke") {
      assertValidElement(element);
    }
    if (ports.hasExisting(element.id) || staged.has(element.id)) {
      throw new RangeError(`Element ID already exists: ${element.id}`);
    }
    staged.set(element.id, element);
  }
  const initialLookup = (id: string) => staged.get(id) ?? ports.getExisting(id);
  const resolved = elements.map((element) =>
    isConnectable(element) ? resolveConnections(element, initialLookup) : element,
  );
  return resolved.map((element) => createInitialRecord(element));
}

interface RecordCreationState {
  readonly capacity: DocumentCapacity;
  readonly records: Map<string, ElementRecord>;
  readonly reverseConnections: Map<string, EndpointReference[]>;
  readonly spatialIndex: UniformSpatialIndex<string>;
}

interface StoreInitializationState extends RecordCreationState {
  readonly bands: StoreBands;
  readonly ranks: Map<string, ElementRank>;
}

export function initializeStoreRecords(
  elements: readonly InkElementV1[],
  state: StoreInitializationState,
): ReadonlyMap<string, ElementRecord> {
  const records = new Map<string, ElementRecord>();
  for (const element of elements) {
    assertValidElement(element);
    if (records.has(element.id)) {
      throw new RangeError(`Duplicate element ID: ${element.id}`);
    }
    records.set(element.id, createInitialRecord(element));
  }
  const lookup = (id: string) => records.get(id)?.element;
  for (const record of records.values()) {
    state.capacity.addInitial(record);
  }
  state.spatialIndex.insertMany(
    [...records.values()].map(({ bounds, element }) => ({ bounds, id: element.id })),
  );
  for (const record of records.values()) {
    assertResolvedConnections(record.element, lookup);
    state.records.set(record.element.id, record);
    addConnectionReferences(state.reverseConnections, record.element);
    const band = renderBandOf(record.element);
    state.ranks.set(record.element.id, { band, rank: state.bands[band].length });
    mutableBand(state.bands, band).push(record.element.id);
  }
  return records;
}

interface StoreCreationState extends RecordCreationState {
  readonly geometryVersion: number;
  readonly ordering: ElementStoreOrdering;
  readonly paintVersion: number;
}

export function createStoreRecords(
  elements: readonly InkElementV1[],
  options: CreateOptions,
  state: StoreCreationState,
) {
  const prepared = prepareCreatedRecords(elements, {
    getExisting: (id) => state.records.get(id)?.element,
    hasExisting: (id) => state.records.has(id),
  });
  const geometryVersion = nextRecordVersion(state.geometryVersion, "geometryVersion");
  const paintVersion = nextRecordVersion(state.paintVersion, "paintVersion");
  const capacityPatch = state.capacity.prepare([], prepared);
  state.spatialIndex.insertMany(
    prepared.map(({ bounds, element }) => ({ bounds, id: element.id })),
  );
  state.capacity.commit(capacityPatch);
  const delta = new DeltaBuilder();
  for (const preparedRecord of prepared) {
    const record = assignRecordVersions(preparedRecord, geometryVersion, paintVersion);
    state.records.set(record.element.id, record);
    addConnectionReferences(state.reverseConnections, record.element);
    state.ordering.insert(record.element, options.placement ?? "front", delta);
    const domains: DeltaDomain[] = ["geometry", "paint", "order", "visibility"];
    if (hasConnections(record.element)) {
      domains.push("connection");
    }
    delta.add(record.element.id, null, record, domains);
  }
  return { delta: delta.build(geometryVersion, paintVersion), geometryVersion, paintVersion };
}

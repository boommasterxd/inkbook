import * as incrementalValidation from "./incremental-validation";
import type {
  DocumentSerializationDelta,
  PreparedDelta,
} from "./incremental-document-serializer-types";
import {
  type ElementValidationDerivation,
  type FontResourceV2,
  type ImageResourceV3,
  type InkElementV1,
  type PageV1,
  validateInkElementV1,
  validateInkPageV1,
} from "../../../domain/schema/public";
import { type SerializationRanks, prepareSerializationRankUpdate } from "./serialization-selection";
import { codecFailure, invalidSnapshot } from "../codec-failure";
import {
  validateInkElementV1Steps,
  validateRuntimeInkElementV1,
  validateRuntimeInkElementV1Steps,
} from "../../../domain/schema/element-validation";
import type { DocumentCodecResult } from "../types";
import type { RenderBand } from "./element-fragments";
import { canonicalizeSerializationElementsSteps } from "./serialization-input-preparation";
import { markStoredStroke } from "../../../domain/elements/stroke-replacement-proof";
import { prepareConnectionTargetCounts } from "./connection-target-counts";
import { prepareSerializationDeltaResourcesSteps } from "./serialization-resource-preparation";
import { prepareSerializationOrdersSteps } from "./serialization-order-preparation";
import { validateInkConnectionRelationsV1Steps } from "../../../domain/schema/snapshot-validation";
import { validateRuntimeReplacementSteps } from "../../../domain/elements/runtime-replacement-validation";

interface PrepareDeltaOptions {
  readonly currentElements: ReadonlyMap<string, InkElementV1>;
  readonly currentOrders: Readonly<Record<RenderBand, string[]>>;
  readonly currentPage: PageV1;
  readonly delta: DocumentSerializationDelta;
}

interface ValidateDeltaOptions {
  readonly aggregate: incrementalValidation.AggregateFacts;
  readonly currentElements: ReadonlyMap<string, InkElementV1>;
  readonly connectionTargets: Map<string, number>;
  readonly currentFacts: ReadonlyMap<string, incrementalValidation.ElementFacts>;
  readonly currentPage: PageV1;
  readonly pageChanged: boolean;
  readonly prepared: PreparedDelta;
  readonly runtimeStrokeBuffers: boolean;
}

interface DeltaStagingModel {
  readonly delta: DocumentSerializationDelta;
  readonly currentPage: PageV1;
  readonly elements: ReadonlyMap<string, InkElementV1>;
  readonly orders: Record<RenderBand, string[]>;
  readonly ranks: SerializationRanks;
  readonly aggregate: incrementalValidation.AggregateFacts;
  readonly facts: ReadonlyMap<string, incrementalValidation.ElementFacts>;
  readonly connectionTargets: Map<string, number>;
  readonly fonts: FontResourceV2[];
  readonly images: ImageResourceV3[];
  readonly runtimeStrokeBuffers: boolean;
}

export function* stageDocumentDeltaSteps(
  source: DeltaStagingModel,
  ownsSamples: boolean,
  nodesPerStep: number,
  signal?: AbortSignal,
) {
  const { delta } = source;
  const prepared = yield* prepareDocumentDeltaSteps(
    {
      currentElements: source.elements,
      currentOrders: source.orders,
      currentPage: source.currentPage,
      delta,
    },
    nodesPerStep,
  );
  if (!prepared.ok) {
    return prepared;
  }
  const facts = yield* validateDocumentDeltaSteps(
    {
      aggregate: source.aggregate,
      currentElements: source.elements,
      currentFacts: source.facts,
      connectionTargets: source.connectionTargets,
      currentPage: source.currentPage,
      pageChanged: delta.page !== undefined,
      prepared: prepared.value,
      runtimeStrokeBuffers: source.runtimeStrokeBuffers,
    },
    nodesPerStep,
  );
  if (!facts.ok) {
    return facts;
  }
  const resources = yield* prepareSerializationDeltaResourcesSteps(
    {
      fonts: source.fonts,
      images: source.images,
      elements: source.elements,
      delta,
      prepared: prepared.value,
    },
    signal,
  );
  if (!resources.ok) {
    return resources;
  }
  const ranks = yield* prepareSerializationRankUpdate(
    { currentOrders: source.orders, nextOrders: prepared.value.orders, currentRanks: source.ranks },
    nodesPerStep,
  );
  const changed = yield* canonicalizeSerializationElementsSteps(
    prepared.value.changed.values(),
    resources.value.fonts,
    source.runtimeStrokeBuffers,
    !ownsSamples,
    nodesPerStep,
  );
  return {
    ok: true as const,
    value: {
      prepared: prepared.value,
      facts: facts.value,
      resources: resources.value,
      ranks,
      changed,
    },
  };
}

function* prepareDocumentDeltaSteps(
  options: PrepareDeltaOptions,
  nodesPerStep = 256,
): Generator<void, DocumentCodecResult<PreparedDelta>> {
  const { delta } = options;
  if (!Number.isSafeInteger(delta.modelRevision) || delta.modelRevision < 0) {
    return codecFailure(
      "invalid-delta",
      "Delta model revision must be a non-negative safe integer.",
    );
  }
  const removed = new Set<string>();
  let visited = 0;
  for (const id of delta.removedIds ?? []) {
    removed.add(id);
    if (++visited % nodesPerStep === 0) {
      yield;
    }
  }
  if (removed.size !== (delta.removedIds?.length ?? 0)) {
    return codecFailure("invalid-delta", "Removed element IDs must be unique.");
  }
  const changed = yield* prepareChangedElements(delta, removed, nodesPerStep);
  if (!changed.ok) {
    return changed;
  }
  const derivations = yield* prepareDerivations(delta, changed.value, nodesPerStep);
  if (!derivations.ok) {
    return derivations;
  }
  const orders = yield* prepareSerializationOrdersSteps(
    {
      currentElements: options.currentElements,
      currentOrders: options.currentOrders,
      changed: changed.value,
      removed,
      ...(delta.orderChanges === undefined ? {} : { orderChanges: delta.orderChanges }),
    },
    nodesPerStep,
  );
  if (!orders.ok) {
    return orders;
  }
  const page = delta.page ?? options.currentPage;
  if (delta.page !== undefined) {
    const validation = validateInkPageV1(page);
    if (!validation.ok) {
      return invalidSnapshot(validation.error);
    }
  }
  return {
    ok: true,
    value: {
      changed: changed.value,
      derivations: derivations.value,
      orders: orders.value,
      removed,
      page,
    },
  };
}

function* validateDocumentDeltaSteps(
  options: ValidateDeltaOptions,
  nodesPerStep = 256,
): Generator<boolean | void, DocumentCodecResult<incrementalValidation.ValidatedDeltaFacts>> {
  const changedFacts = yield* validateChangedFacts(options, nodesPerStep);
  if (!changedFacts.ok) {
    return changedFacts;
  }
  const aggregate = yield* incrementalValidation.updateAggregateFactsSteps(
    options.aggregate,
    options.currentFacts,
    changedFacts.value,
    options.prepared.removed,
    nodesPerStep,
  );
  if (
    (options.prepared.changed.size > 0 || options.prepared.removed.size > 0) &&
    (yield* incrementalValidation.connectionRelationsAffectedSteps(
      options.currentElements,
      options.prepared.changed,
      options.prepared.removed,
      options.connectionTargets,
      nodesPerStep,
    ))
  ) {
    const elements: InkElementV1[] = [];
    let visited = 0;
    for (const band of ["image", "highlight", "content"] as const) {
      for (const id of options.prepared.orders[band]) {
        elements.push(options.prepared.changed.get(id) ?? options.currentElements.get(id)!);
        if (++visited % nodesPerStep === 0) {
          yield;
        }
      }
    }
    const validation = yield* validateInkConnectionRelationsV1Steps(elements);
    if (!validation.ok) {
      return invalidSnapshot(validation.error);
    }
  }
  const aggregateError = incrementalValidation.validateAggregateFacts(
    aggregate,
    options.pageChanged ? options.prepared.page : options.currentPage,
  );
  return aggregateError === null
    ? {
        ok: true,
        value: {
          aggregate,
          changed: changedFacts.value,
          connectionTargets: yield* prepareConnectionTargetCounts(
            options.connectionTargets,
            options.currentElements,
            options.prepared.changed,
            options.prepared.removed,
            nodesPerStep,
          ),
        },
      }
    : invalidSnapshot(aggregateError);
}

function* prepareChangedElements(
  delta: DocumentSerializationDelta,
  removed: ReadonlySet<string>,
  nodesPerStep: number,
): Generator<void, DocumentCodecResult<ReadonlyMap<string, InkElementV1>>> {
  const changed = new Map<string, InkElementV1>();
  for (const element of delta.changedElements ?? []) {
    if (removed.has(element.id) || changed.has(element.id)) {
      return codecFailure(
        "invalid-delta",
        "Changed and removed element IDs must be disjoint and unique.",
      );
    }
    changed.set(element.id, element);
    if (changed.size % nodesPerStep === 0) {
      yield;
    }
  }
  return { ok: true, value: changed };
}

function* prepareDerivations(
  delta: DocumentSerializationDelta,
  changed: ReadonlyMap<string, InkElementV1>,
  nodesPerStep: number,
): Generator<void, DocumentCodecResult<ReadonlyMap<string, ElementValidationDerivation>>> {
  const derivations = new Map<string, ElementValidationDerivation>();
  for (const derivation of delta.changedElementDerivations ?? []) {
    if (!changed.has(derivation.elementId) || derivations.has(derivation.elementId)) {
      return codecFailure(
        "invalid-delta",
        "Changed element derivations must uniquely match changed elements.",
      );
    }
    derivations.set(derivation.elementId, derivation);
    if (derivations.size % nodesPerStep === 0) {
      yield;
    }
  }
  return { ok: true, value: derivations };
}

function* validateChangedFacts(
  options: ValidateDeltaOptions,
  nodesPerStep: number,
): Generator<
  boolean | void,
  DocumentCodecResult<ReadonlyMap<string, incrementalValidation.ElementFacts>>
> {
  const changedFacts = new Map<string, incrementalValidation.ElementFacts>();
  try {
    for (const element of options.prepared.changed.values()) {
      let validation;
      if (options.runtimeStrokeBuffers) {
        validation = yield* validateRuntimeChange(
          options.currentElements.get(element.id),
          element,
          nodesPerStep,
        );
      } else {
        if (Number.isFinite(nodesPerStep)) {
          validation = yield* validateInkElementV1Steps(element, {}, nodesPerStep, nodesPerStep);
        } else {
          validation = validateInkElementV1(element);
        }
      }
      if (!validation.ok) {
        return invalidSnapshot(validation.error);
      }
      changedFacts.set(
        element.id,
        yield* incrementalValidation.validatedDeltaElementFactsSteps(
          element,
          options.prepared.derivations.get(element.id),
          options.currentFacts.get(element.id),
          nodesPerStep,
        ),
      );
      if (changedFacts.size % nodesPerStep === 0) {
        yield;
      }
    }
  } catch {
    return codecFailure("invalid-delta", "Changed element derivation is inconsistent.");
  }
  return { ok: true, value: changedFacts };
}

function* validateRuntimeChange(
  current: InkElementV1 | undefined,
  replacement: InkElementV1,
  nodesPerStep: number,
) {
  // Current runtime records passed schema validation and own their transferred sample buffers.
  if (current?.kind === "stroke" && current.points instanceof Float64Array) {
    return yield* validateRuntimeReplacementSteps(
      markStoredStroke(current),
      replacement,
      nodesPerStep,
      nodesPerStep,
    );
  }
  return Number.isFinite(nodesPerStep)
    ? yield* validateRuntimeInkElementV1Steps(replacement, {}, nodesPerStep, nodesPerStep)
    : validateRuntimeInkElementV1(replacement);
}

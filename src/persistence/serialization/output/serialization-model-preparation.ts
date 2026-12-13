import * as facts from "./incremental-validation";
import type {
  InkElementV1,
  InkSnapshotV1,
  PageV1,
  SnapshotValidationDerivations,
} from "../../../domain/schema/public";
import {
  type RenderBand,
  renderBandOf as elementRenderBand,
} from "../../../domain/commands/render-bands";
import { type SerializationRanks, prepareSerializationRanks } from "./serialization-selection";
import {
  canonicalElementWithFontResourcesSteps,
  canonicalPage,
} from "../metadata/canonical-snapshot";
import {
  captureDeltaInputSteps,
  captureSnapshotInputSteps,
  copySerializationElementsSteps,
} from "./serialization-input-preparation";
import { codecFailure, invalidSnapshot } from "../codec-failure";
import {
  validateInkSnapshotV1Steps,
  validateRuntimeInkSnapshotV1Steps,
} from "../../../domain/schema/snapshot-validation";
import type { DocumentCodecResult } from "../types";
import type { DocumentSerializationDelta } from "./incremental-document-serializer-types";
import { closeIterator } from "../../scheduling/close-iterator";
import { toValidationError } from "../../../domain/schema/validation-internals";
import { updateConnectionTargetCounts } from "./connection-target-counts";
import { validateSnapshotResourcesSteps } from "./serialization-resource-preparation";

export interface PreparedSerializationModel {
  readonly imageResources: NonNullable<InkSnapshotV1["imageResources"]>;
  readonly fontResources: NonNullable<InkSnapshotV1["fontResources"]>;
  readonly elements: Map<string, InkElementV1>;
  readonly facts: Map<string, facts.ElementFacts>;
  readonly connectionTargets: Map<string, number>;
  readonly aggregate: facts.AggregateFacts;
  readonly orders: Record<RenderBand, string[]>;
  readonly ranks: SerializationRanks;
  readonly page: PageV1;
  readonly revision: number;
  readonly runtimeStrokeBuffers: boolean;
}

export interface SerializationModelPreparationOptions {
  readonly runtimeStrokeBuffers: boolean;
  readonly ownsRuntimeSamples: boolean;
  readonly derivations?: SnapshotValidationDerivations;
  readonly nodesPerStep?: number;
}

/** Prepare all records and derived facts without mutating the current serializer or its caches. */
export function* prepareSerializationModelSteps(
  snapshot: InkSnapshotV1,
  options: SerializationModelPreparationOptions,
): Generator<void, DocumentCodecResult<PreparedSerializationModel>> {
  const nodesPerStep = options.nodesPerStep ?? 256;
  if (options.runtimeStrokeBuffers && !options.ownsRuntimeSamples) {
    try {
      const header = yield* captureSnapshotInputSteps(snapshot);
      snapshot = { ...header, elements: yield* copySerializationElementsSteps(header.elements) };
    } catch (error) {
      return invalidSnapshot(toValidationError(error));
    }
  }
  let { derivations } = options;
  if (derivations === undefined) {
    const validation = yield* options.runtimeStrokeBuffers
      ? validateRuntimeInkSnapshotV1Steps(snapshot)
      : validateInkSnapshotV1Steps(snapshot);
    if (!validation.ok) {
      return invalidSnapshot(validation.error);
    }
    snapshot = validation.value;
    ({ derivations } = validation);
  }
  if (derivations.elements.length !== snapshot.elements.length) {
    return codecFailure("invalid-delta", "Validated element derivations are incomplete.");
  }
  const imageResources = yield* validateSnapshotResourcesSteps(snapshot);
  if (imageResources === null) {
    return codecFailure("snapshot-invalid", "Document resource content is invalid.");
  }
  const elements = new Map<string, InkElementV1>();
  const elementFacts = new Map<string, facts.ElementFacts>();
  const connectionTargets = new Map<string, number>();
  const orders: Record<RenderBand, string[]> = { image: [], content: [], highlight: [] };
  try {
    for (let index = 0; index < snapshot.elements.length; index += 1) {
      const source = snapshot.elements[index]!;
      const element = yield* canonicalElementWithFontResourcesSteps(
        source,
        snapshot.fontResources ?? [],
        options.runtimeStrokeBuffers,
      );
      const derived = yield* facts.elementFactsSteps(
        element,
        derivations.elements[index],
        nodesPerStep,
      );
      elements.set(element.id, element);
      elementFacts.set(element.id, derived);
      updateConnectionTargetCounts(connectionTargets, element, 1);
      orders[elementRenderBand(element)].push(element.id);
      if ((index + 1) % nodesPerStep === 0) {
        yield;
      }
    }
  } catch {
    return codecFailure("invalid-delta", "Validated element derivation is inconsistent.");
  }
  const aggregate = yield* facts.aggregateElementFactsSteps(elementFacts.values(), nodesPerStep);
  return {
    ok: true,
    value: {
      imageResources,
      fontResources: snapshot.fontResources ?? [],
      elements,
      facts: elementFacts,
      connectionTargets,
      aggregate,
      orders,
      ranks: yield* prepareSerializationRanks(orders, nodesPerStep),
      page: canonicalPage(snapshot.page),
      revision: snapshot.revision,
      runtimeStrokeBuffers: options.runtimeStrokeBuffers,
    },
  };
}

/** Yield markers are only opportunities to consult the injected scheduler, never handoff quotas. */
export async function consumeSerializationSteps<T>(
  steps: Generator<unknown, T>,
  context: { readonly signal?: AbortSignal; checkpoint?(): Promise<void> | undefined },
): Promise<T> {
  try {
    for (;;) {
      context.signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) {
        return step.value;
      }
      const pending = context.checkpoint?.();
      if (pending !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        await pending;
      }
    }
  } finally {
    closeIterator(steps);
  }
}

export function completeSerializationSteps<T>(steps: Generator<unknown, T>): T {
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

export async function copySerializationDelta(
  delta: DocumentSerializationDelta,
  context: { readonly signal: AbortSignal; checkpoint(): Promise<void> | undefined },
): Promise<DocumentSerializationDelta> {
  const captured = await consumeSerializationSteps(captureDeltaInputSteps(delta), context);
  if (captured.changedElements === undefined) {
    return captured;
  }
  const changedElements = await consumeSerializationSteps(
    copySerializationElementsSteps(captured.changedElements),
    context,
  );
  return { ...captured, changedElements };
}

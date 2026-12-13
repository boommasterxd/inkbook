import type { FontResourceV2, InkElementV1, InkSnapshotV1 } from "../../../domain/schema/public";
import {
  captureRuntimeElementHeader,
  captureRuntimeHeaderSteps,
  copyStrokeSamplesToRuntimeSteps,
} from "../../../domain/elements/runtime-element-copy";
import type { DocumentSerializationDelta } from "./incremental-document-serializer-types";
import { FILE_SCHEMA_LIMITS } from "../../../domain/schema/constants";
import { canonicalElementWithFontResourcesSteps } from "../metadata/canonical-snapshot";
import { fail } from "../../../domain/schema/validation-internals";

const SNAPSHOT_BODY_KEYS = new Set(["elements", "fontResources", "imageResources"] as const);

export function* canonicalizeSerializationElementsSteps(
  source: Iterable<InkElementV1>,
  resources: readonly FontResourceV2[],
  runtimeStrokeBuffers: boolean,
  copyRuntimeStrokeBuffers: boolean,
  nodesPerStep: number,
): Generator<void, Map<string, InkElementV1>> {
  const elements = new Map<string, InkElementV1>();
  for (const element of source) {
    elements.set(
      element.id,
      yield* canonicalElementWithFontResourcesSteps(
        element,
        resources,
        runtimeStrokeBuffers,
        copyRuntimeStrokeBuffers,
      ),
    );
    if (elements.size % nodesPerStep === 0) {
      yield;
    }
  }
  return elements;
}

/** Capture external values into private candidates before schema validation may yield. */
export function* captureSnapshotInputSteps(
  snapshot: InkSnapshotV1,
): Generator<void, InkSnapshotV1> {
  const header = captureRuntimeElementHeader(snapshot, SNAPSHOT_BODY_KEYS);
  const elements = yield* captureListSteps(snapshot.elements);
  const fontResources =
    snapshot.fontResources === undefined
      ? undefined
      : yield* captureListSteps(snapshot.fontResources, (resource) =>
          captureRuntimeElementHeader(resource),
        );
  const imageResources =
    snapshot.imageResources === undefined
      ? undefined
      : yield* captureListSteps(snapshot.imageResources, (resource) =>
          captureRuntimeElementHeader(resource),
        );
  return {
    ...header,
    ...(imageResources === undefined ? {} : { imageResources }),
    elements,
    ...(fontResources === undefined ? {} : { fontResources }),
  };
}

export function* captureDeltaInputSteps<T extends DocumentSerializationDelta>(
  source: T,
): Generator<void, T> {
  const delta = { ...source };
  const page = delta.page === undefined ? undefined : captureRuntimeElementHeader(delta.page);
  const removed = delta.removedIds;
  const orderChanges = yield* captureOrdersSteps(delta.orderChanges);
  const derivations = delta.changedElementDerivations;
  const changed = delta.changedElements;
  const fontResources =
    delta.fontResources === undefined
      ? undefined
      : yield* captureListSteps(delta.fontResources, (resource) =>
          captureRuntimeElementHeader(resource),
        );
  const removedIds = removed === undefined ? undefined : yield* captureListSteps(removed);
  const imageResources =
    delta.imageResources === undefined
      ? undefined
      : yield* captureListSteps(delta.imageResources, (resource) =>
          captureRuntimeElementHeader(resource),
        );
  const changedElementDerivations =
    derivations === undefined
      ? undefined
      : yield* captureListSteps(derivations, (derivation) =>
          captureRuntimeElementHeader(derivation),
        );
  const changedElements = changed === undefined ? undefined : yield* captureListSteps(changed);
  return {
    ...delta,
    ...(imageResources === undefined ? {} : { imageResources }),
    ...(fontResources === undefined ? {} : { fontResources }),
    ...(page === undefined ? {} : { page }),
    ...(removedIds === undefined ? {} : { removedIds }),
    ...(orderChanges === undefined ? {} : { orderChanges }),
    ...(changedElementDerivations === undefined ? {} : { changedElementDerivations }),
    ...(changedElements === undefined ? {} : { changedElements }),
  };
}

/** Reuses the canonical domain header and sample-copy leaves, without a second validator. */
export function* copySerializationElementsSteps(
  elements: readonly InkElementV1[],
): Generator<void, InkElementV1[]> {
  const candidate: InkElementV1[] = [];
  const samples = { strokes: 0, strokePoints: 0 };
  for (const element of elements) {
    const header = yield* captureRuntimeHeaderSteps(element);
    if (header.kind === "stroke") {
      if (element.kind !== "stroke") {
        throw new TypeError("Stroke kind changed during capture.");
      }
      assertStagedSampleCapacity(samples, element.points.length, `$.elements[${candidate.length}]`);
      const points = yield* copyStrokeSamplesToRuntimeSteps(element.points);
      candidate.push({ ...header, points });
    } else {
      candidate.push(header);
    }
    if (candidate.length % 256 === 0) {
      yield;
    }
  }
  return candidate;
}

/** Apply existing document capacity before privately allocating the next sample buffer. */
export function assertStagedSampleCapacity(
  counts: { strokes: number; strokePoints: number },
  length: number,
  path: string,
): void {
  counts.strokes += 1;
  counts.strokePoints += length / 3;
  if (counts.strokes > FILE_SCHEMA_LIMITS.strokes) {
    fail("stroke-limit-exceeded", path, "Stroke count exceeds the configured limit.");
  }
  if (counts.strokePoints > FILE_SCHEMA_LIMITS.strokePoints) {
    fail("stroke-point-limit-exceeded", path, "Stroke point count exceeds the configured limit.");
  }
}

function captureListSteps<T>(source: readonly T[]): Generator<void, T[]>;
function captureListSteps<T, U>(
  source: readonly T[],
  capture: (value: T) => U,
): Generator<void, U[]>;
function* captureListSteps<T, U>(
  source: readonly T[],
  capture?: (value: T) => U,
): Generator<void, (T | U)[]> {
  assertSerializationList(source);
  const { length } = source;
  const candidate: (T | U)[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Reflect.getOwnPropertyDescriptor(source, index);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw new TypeError("Serialization lists must contain dense enumerable data values.");
    }
    const { value } = descriptor;
    candidate.push(capture === undefined ? value : capture(value));
    if ((index + 1) % 256 === 0) {
      yield;
    }
  }
  let keys = 0;
  // oxlint-disable-next-line typescript/no-for-in-array -- Bound hostile collection-key validation without allocating a complete key list.
  for (const key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) {
      continue;
    }
    if (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= length) {
      throw new TypeError("Serialization lists must contain indexed values only.");
    }
    if (++keys % 256 === 0) {
      yield;
    }
  }
  return candidate;
}

function assertSerializationList(source: unknown): void {
  if (
    !Array.isArray(source) ||
    Object.getPrototypeOf(source) !== Array.prototype ||
    Object.getOwnPropertySymbols(source).length > 0
  ) {
    throw new TypeError("Serialization lists must use plain arrays without symbols.");
  }
  if (source.length > FILE_SCHEMA_LIMITS.elements) {
    fail("element-limit-exceeded", "$.elements", "Element count exceeds the configured limit.");
  }
}

function* captureOrdersSteps(
  orders: DocumentSerializationDelta["orderChanges"],
): Generator<void, DocumentSerializationDelta["orderChanges"]> {
  if (orders === undefined) {
    return undefined;
  }
  const captured: Partial<Record<"image" | "highlight" | "content", readonly string[]>> = {};
  for (const band of ["image", "highlight", "content"] as const) {
    const source = orders[band];
    if (source !== undefined) {
      captured[band] = yield* captureListSteps(source);
    }
  }
  return captured;
}

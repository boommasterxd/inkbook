import {
  type ElementValidationDerivation,
  type InkElementV1,
  MAX_STROKE_POINTS,
  type StrokeElementV1,
  type StrokeSamplesV1,
  validatedElementDerivationBounds,
} from "../../../../domain/schema/public";
import { adoptLocalStrokeArray, isNativeFloat64Array } from "../../../serialization/transfer-array";
import {
  attachCapturedStrokeSamples,
  captureImmutableRuntimeElementHeader,
  captureRuntimeElementHeader,
  captureRuntimeHeaderSteps,
  copyStrokeSamplesToRuntimeSteps,
} from "../../../../domain/elements/runtime-element-copy";
import {
  completeSerializationSteps,
  consumeSerializationSteps,
} from "../../../serialization/output/serialization-model-preparation";
import { prepareInsertionElementSteps } from "../../../../domain/store/mutations/prepared-insertion-element";
import { validateRuntimeSamplesSteps } from "../model/runtime-elements";

type NonStrokeElement = Exclude<InkElementV1, StrokeElementV1>;
type PackedStroke = Omit<StrokeElementV1, "points"> & { readonly pointsBufferIndex: number };
type PackedElement = NonStrokeElement | PackedStroke;
const PACKED_STROKE_FIELDS = new Set(["pointsBufferIndex"] as const);

export interface PackedElements {
  readonly pointBuffers: readonly Float64Array[];
  readonly records: readonly PackedElement[];
}

export interface RuntimeWireSliceOptions {
  readonly checkpoint: () => Promise<void> | undefined;
  readonly signal: AbortSignal;
  readonly reusePoints?: (element: InkElementV1) => boolean | "retired";
}

export function packElements(elements: readonly InkElementV1[]): PackedElements {
  return completeSerializationSteps(packElementsSteps(elements));
}

export function packElementsChunked(
  elements: readonly InkElementV1[],
  options: RuntimeWireSliceOptions,
): Promise<PackedElements> {
  return consumeSerializationSteps(packElementsSteps(elements, options.reusePoints), options);
}

/** The hosted unlock producer has already completed semantic sample validation. */
export function packValidatedElementsChunked(
  elements: readonly InkElementV1[],
  derivations: readonly ElementValidationDerivation[],
  options: RuntimeWireSliceOptions,
): Promise<PackedElements> {
  return consumeSerializationSteps(packElementsSteps(elements, undefined, derivations), options);
}

function* packElementsSteps(
  elements: readonly InkElementV1[],
  reusePoints?: (element: InkElementV1) => boolean | "retired",
  derivations?: readonly ElementValidationDerivation[],
): Generator<void, PackedElements> {
  if (derivations !== undefined && elements.length !== derivations.length) {
    throw new TypeError("Validated element derivations are incomplete.");
  }
  const pointBuffers: Float64Array[] = [];
  const records: PackedElement[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    const source = elements[index]!;
    if (derivations !== undefined) {
      assertMatchingDerivation(source, derivations[index]!);
    }
    const header =
      derivations !== undefined && source.kind === "stroke"
        ? unlockStrokeHeader(source)
        : yield* captureRuntimeHeaderSteps(source);
    if (header.kind !== "stroke") {
      records.push(header);
    } else {
      if (source.kind !== "stroke") {
        throw new TypeError("Stroke kind changed during wire capture.");
      }
      const pointsBufferIndex = yield* packStrokePointsSteps(
        source,
        pointBuffers,
        reusePoints?.(source),
        derivations !== undefined,
      );
      records.push({ ...header, pointsBufferIndex });
    }
    if ((index + 1) % 64 === 0) {
      yield;
    }
  }
  return { pointBuffers, records };
}

/** Only the private validated unlock batch uses structured clone for its nested header fields. */
function unlockStrokeHeader(stroke: StrokeElementV1): Omit<StrokeElementV1, "points"> {
  const { points: _points, ...header } = stroke;
  return header;
}

function* packStrokePointsSteps(
  source: StrokeElementV1,
  pointBuffers: Float64Array[],
  reuse: boolean | "retired" | undefined,
  validated: boolean,
): Generator<void, number> {
  if (reuse === "retired") {
    return -2;
  }
  if (reuse === true) {
    return -1;
  }
  const index = pointBuffers.length;
  const points = yield* copyStrokeSamplesToRuntimeSteps(source.points);
  if (!validated) {
    yield* validateRuntimeSamplesSteps(points);
  }
  pointBuffers.push(points);
  return index;
}

/** Only the identity-checked owned unlock channel may bypass repeated sample scans. */
export function unpackValidatedElements(
  packed: PackedElements,
  derivations: readonly ElementValidationDerivation[],
): InkElementV1[] {
  const elements = completeSerializationSteps(unpackElementBuffersSteps(packed, undefined, true));
  if (elements.length !== derivations.length) {
    throw new TypeError("Validated element derivations are incomplete.");
  }
  for (let index = 0; index < elements.length; index += 1) {
    assertMatchingDerivation(elements[index]!, derivations[index]!);
  }
  return elements;
}

export function unpackElementsSteps(
  packed: PackedElements,
  resolvePoints?: (id: string, retired?: boolean) => StrokeSamplesV1,
): Generator<void, InkElementV1[]> {
  return unpackElementBuffersSteps(packed, resolvePoints, false);
}

/** Capture and completely validate wire values before publishing immutable insertions. */
export function unpackInsertionElementsSteps(
  packed: PackedElements,
): Generator<boolean | void, InkElementV1[]> {
  return unpackElementBuffersSteps(packed, undefined, false, prepareInsertionElementSteps);
}

function unpackElementBuffersSteps(
  packed: PackedElements,
  resolvePoints: ((id: string, retired?: boolean) => StrokeSamplesV1) | undefined,
  validated: boolean,
): Generator<void, InkElementV1[]>;
function unpackElementBuffersSteps(
  packed: PackedElements,
  resolvePoints: ((id: string, retired?: boolean) => StrokeSamplesV1) | undefined,
  validated: boolean,
  prepareElement: typeof prepareInsertionElementSteps,
): Generator<boolean | void, InkElementV1[]>;
function* unpackElementBuffersSteps(
  packed: PackedElements,
  resolvePoints: ((id: string, retired?: boolean) => StrokeSamplesV1) | undefined,
  validated = false,
  prepareElement?: typeof prepareInsertionElementSteps,
): Generator<boolean | void, InkElementV1[]> {
  if (!hasPackedArrays(packed)) {
    throw new TypeError("Packed elements must contain record and point-buffer arrays.");
  }
  const used = new Set<number>();
  const elements: InkElementV1[] = [];
  for (let recordIndex = 0; recordIndex < packed.records.length; recordIndex += 1) {
    const record = packed.records[recordIndex]!;
    const element = yield* unpackWireElementSteps(
      record,
      packed,
      used,
      resolvePoints,
      validated,
      prepareElement !== undefined,
    );
    elements.push(prepareElement === undefined ? element : yield* prepareElement(element));
    if ((recordIndex + 1) % 64 === 0) {
      yield;
    }
  }
  if (used.size !== packed.pointBuffers.length) {
    throw new RangeError("Every stroke point buffer must be referenced exactly once.");
  }
  return elements;
}

function* unpackWireElementSteps(
  record: PackedElement,
  packed: PackedElements,
  used: Set<number>,
  resolvePoints: ((id: string, retired?: boolean) => StrokeSamplesV1) | undefined,
  validated: boolean,
  prepareInsertion: boolean,
): Generator<void, InkElementV1> {
  if (!isPackedStroke(record)) {
    return prepareInsertion && Object.getOwnPropertyDescriptor(record, "kind")?.value !== "text"
      ? captureImmutableRuntimeElementHeader(record)
      : yield* captureRuntimeHeaderSteps(record);
  }
  if (prepareInsertion) {
    const header = captureImmutableRuntimeElementHeader(record, PACKED_STROKE_FIELDS);
    const points = yield* unpackStrokePointsSteps(record, packed, used, resolvePoints, true);
    return attachCapturedStrokeSamples(header, points);
  }
  const { pointsBufferIndex: _bufferIndex, ...header } = captureRuntimeElementHeader(record);
  const points = yield* unpackStrokePointsSteps(record, packed, used, resolvePoints, validated);
  return { ...header, points };
}

function isPackedStroke(record: PackedElement): record is PackedStroke {
  return Object.getOwnPropertyDescriptor(record, "kind")?.value === "stroke";
}

function* unpackStrokePointsSteps(
  record: PackedStroke,
  packed: PackedElements,
  used: Set<number>,
  resolvePoints: ((id: string, retired?: boolean) => StrokeSamplesV1) | undefined,
  validated: boolean,
): Generator<void, StrokeSamplesV1> {
  const index = record.pointsBufferIndex;
  if ((index === -1 || index === -2) && resolvePoints !== undefined) {
    return resolvePoints(record.id, index === -2);
  }
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= packed.pointBuffers.length ||
    used.has(index)
  ) {
    throw new RangeError("Stroke point-buffer index is invalid or reused.");
  }
  const transferred = packed.pointBuffers[index];
  if (!isNativeFloat64Array(transferred)) {
    throw new TypeError("Stroke points must use a Float64Array wire buffer.");
  }
  const points = adoptLocalStrokeArray(transferred);
  used.add(index);
  if (!validated) {
    return yield* validateRuntimeSamplesSteps(points);
  }
  if (points.length < 3 || points.length % 3 !== 0 || points.length / 3 > MAX_STROKE_POINTS) {
    throw new RangeError("Validated stroke point-buffer length is invalid.");
  }
  return points;
}

function hasPackedArrays(packed: PackedElements): boolean {
  return Array.isArray(packed.records) && Array.isArray(packed.pointBuffers);
}

function assertMatchingDerivation(
  element: InkElementV1,
  derivation: ElementValidationDerivation,
): void {
  validatedElementDerivationBounds(element, derivation);
  if (element.kind === "stroke" && derivation.strokeSampleExtrema === undefined) {
    throw new TypeError("Validated stroke sample extrema are missing.");
  }
}

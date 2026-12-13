import type { InkElementV1, StrokeElementV1 } from "../../schema/public";
import {
  captureRuntimeElementHeader,
  captureRuntimeTextElementSteps,
  copyStrokeSamplesToImmutableJsonSteps,
  preparedInsertionHeader,
} from "../../elements/runtime-element-copy";
import type { Bounds } from "../../geometry/primitives";
import { calculateElementBoundsSteps } from "../../geometry/bounds";
import { takeImmutableElementOwnershipSteps } from "../records/immutability";
import { validateInkElementV1Steps } from "../../schema/element-validation";

const boundsByElement = new WeakMap<object, Readonly<Bounds>>();

export function preparedInsertionBounds(element: object): Readonly<Bounds> | undefined {
  return boundsByElement.get(element);
}

/** Synchronous canvas creation accepts JSON strokes. Worker decoding owns typed buffer input. */
export function prepareStrokeInsertion(stroke: StrokeElementV1): StrokeElementV1 {
  if (boundsByElement.has(stroke)) {
    return stroke;
  }
  const steps = prepareInsertionElementSteps(stroke, "json-stroke");
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  if (step.value.kind !== "stroke") {
    throw new TypeError("Stroke preparation must produce a stroke.");
  }
  return step.value;
}

/** Validation and bounds belong to the same privately staged, immutable JSON element. */
export function* prepareInsertionElementSteps(
  element: InkElementV1,
  input: "runtime" | "json-stroke" = "runtime",
): Generator<boolean | void, InkElementV1> {
  if (boundsByElement.has(element)) {
    return element;
  }
  const header =
    preparedInsertionHeader(element) ??
    (element.kind === "text"
      ? yield* captureRuntimeTextElementSteps(element)
      : captureRuntimeElementHeader(element));
  const descriptor = Object.getOwnPropertyDescriptor(element, "points");
  const samples: unknown = descriptor?.value;
  if (input === "json-stroke" && (header.kind !== "stroke" || !Array.isArray(samples))) {
    throw new RangeError("Stroke creation requires JSON samples.");
  }
  if (
    header.kind === "stroke" &&
    (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable)
  ) {
    throw new TypeError("Stroke samples must be an own data property.");
  }
  const staged =
    header.kind === "stroke"
      ? { ...header, points: yield* copyStrokeSamplesToImmutableJsonSteps(samples) }
      : header;
  const validation = yield* validateInkElementV1Steps(staged, {}, 2048, 256);
  if (!validation.ok) {
    throw new RangeError(`Invalid insertion element: ${validation.error.code}`);
  }
  const bounds = Object.freeze(yield* calculateElementBoundsSteps(validation.value));
  const immutable = yield* takeImmutableElementOwnershipSteps(validation.value);
  boundsByElement.set(immutable, bounds);
  return immutable;
}

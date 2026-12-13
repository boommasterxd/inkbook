import type { ImmutableInkElement } from "../types";
import type { InkElementV1 } from "../../schema/public";
import { copyRuntimeElementSteps } from "../../elements/runtime-element-copy";
import { isElementLockReplacement } from "./element-lock";

import { validateRuntimeInkElementV1Steps } from "../../schema/element-validation";
import { validatedSampleExtrema } from "../../schema/stroke-sample-extrema";

export function* immutableElementSteps(
  element: InkElementV1,
): Generator<void, ImmutableInkElement> {
  const validated =
    element.kind === "stroke" && validatedSampleExtrema(element.points) !== undefined;
  const clone = yield* copyRuntimeElementSteps(element);
  if (validated && clone.kind === "stroke") {
    const steps = validateRuntimeInkElementV1Steps(clone, {}, 2048, 256);
    let step = steps.next();
    while (!step.done) {
      yield;
      step = steps.next();
    }
    const validation = step.value;
    if (!validation.ok) {
      throw new RangeError(`Invalid immutable element: ${validation.error.code}`);
    }
  }
  return yield* takeImmutableElementOwnershipSteps(clone);
}

/** Preserve an unchanged owned sample buffer while copying all replaceable fields. */
export function* immutableReplacementSteps(
  element: InkElementV1,
  source: ImmutableInkElement,
): Generator<void, ImmutableInkElement> {
  if (isElementLockReplacement(source, element)) {
    return element;
  }
  if (element.kind === "text" && source.kind === "text") {
    return yield* takeImmutableElementOwnershipSteps(
      yield* copyRuntimeElementSteps(element, undefined, source),
    );
  }
  if (element.kind !== "stroke" || source.kind !== "stroke" || element.points !== source.points) {
    return yield* immutableElementSteps(element);
  }
  const fields = yield* immutableElementSteps({ ...element, points: [0, 0, 0.5] });
  return Object.freeze({ ...fields, points: source.points });
}

/** The caller must relinquish every mutable alias after transferring ownership. */
export function takeImmutableElementOwnership<T extends InkElementV1>(element: T): T {
  if (Object.isFrozen(element)) {
    return element;
  }
  if (element.kind === "stroke" && Array.isArray(element.points)) {
    Object.freeze(element.points);
  }
  freezeValue(element);
  return element;
}

export function* takeImmutableElementOwnershipSteps<T extends InkElementV1>(
  element: T,
): Generator<void, T> {
  if (element.kind !== "text") {
    return takeImmutableElementOwnership(element);
  }
  yield* freezeTextValueSteps(element, { nodes: 0 });
  return element;
}

function* freezeTextValueSteps(value: unknown, progress: { nodes: number }): Generator<void, void> {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) {
      yield* freezeTextValueSteps(child, progress);
    }
  } else {
    for (const child of Object.values(value)) {
      yield* freezeTextValueSteps(child, progress);
    }
  }
  Object.freeze(value);
  if (++progress.nodes % 256 === 0) {
    yield;
  }
}

export function mutableElement(element: ImmutableInkElement): InkElementV1 {
  return drainSteps(mutableElementSteps(element));
}

export function* mutableElementSteps(element: ImmutableInkElement): Generator<void, InkElementV1> {
  return yield* copyRuntimeElementSteps(element);
}

function drainSteps<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

function freezeValue(value: unknown): void {
  // Typed-array elements cannot be frozen in ECMAScript. Their immutability is
  // provided by exclusive ownership and readonly domain types instead.
  if (
    value === null ||
    typeof value !== "object" ||
    value instanceof Float64Array ||
    Object.isFrozen(value)
  ) {
    return;
  }
  const children: readonly unknown[] = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) {
    freezeValue(child);
  }
  Object.freeze(value);
}

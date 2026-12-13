import {
  DEFAULT_SAMPLE_COPY_STEP,
  type SampleBuffer,
  type SampleSource,
  allocateSampleCopy,
  assertSampleArrayKeysSteps,
  assertSampleCopyInput,
  compareSampleRange,
  copySampleRange,
} from "./runtime-sample-copy";
import {
  copyImmutableJsonSampleSteps,
  copySampleBufferSteps,
} from "./runtime-sample-copy-producer";
import { MAX_JSON_DEPTH } from "../schema/constants";
import { hasPlainJsonRecordPrototype } from "../schema/validation-internals";

type CapturedHeader<T extends object> = (T extends { kind: "stroke" } ? Omit<T, "points"> : T) &
  Record<string, unknown>;

const MAX_HEADER_NODES = 256;
const MAX_TEXT_HEADER_NODES = 500_000;
const immutableCapturedHeaders = new WeakSet();

interface HeaderCopyBudget {
  remaining: number;
  readonly ancestors: Set<object>;
}

/** Stroke protocol fields are removed only after every header descriptor is captured safely. */
export function captureImmutableRuntimeElementHeader<T extends object>(
  element: T,
): CapturedHeader<T>;
export function captureImmutableRuntimeElementHeader<
  T extends { kind: "stroke" },
  K extends keyof T & string,
>(element: T, excludedStrokeKeys: ReadonlySet<K>): Omit<T, "points" | K> & Record<string, unknown>;
export function captureImmutableRuntimeElementHeader(
  element: object,
  excludedKeys?: ReadonlySet<string>,
): Record<string, unknown>;
export function captureImmutableRuntimeElementHeader(
  element: object,
  excludedStrokeKeys?: ReadonlySet<string>,
): Record<string, unknown> {
  const captured = captureRuntimeElementHeader(element);
  const header =
    captured.kind === "stroke" && excludedStrokeKeys !== undefined
      ? Object.fromEntries(Object.entries(captured).filter(([key]) => !excludedStrokeKeys.has(key)))
      : captured;
  if (freezeCapturedHeader(header)) {
    immutableCapturedHeaders.add(header);
  }
  return header;
}

/** Only header ownership is reused; the attached samples remain untrusted input. */
export function attachCapturedStrokeSamples<T extends Record<string, unknown>>(
  header: T,
  points: SampleSource,
): T & { readonly points: SampleSource } {
  if (!immutableCapturedHeaders.has(header)) {
    throw new TypeError("Stroke samples require a privately captured immutable header.");
  }
  const element = Object.freeze({ ...header, points });
  immutableCapturedHeaders.add(element);
  return element;
}

export function preparedInsertionHeader(element: object): Record<string, unknown> | undefined {
  if (!immutableCapturedHeaders.has(element)) {
    return undefined;
  }
  assertHeaderRecord(element);
  const header = element;
  if (header.kind !== "stroke") {
    return header;
  }
  const { points: _points, ...fields } = header;
  return fields;
}

function freezeCapturedHeader(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return true;
  }
  if (value instanceof Float64Array) {
    return false;
  }
  let immutable = true;
  for (const child of Object.values(value)) {
    immutable = freezeCapturedHeader(child) && immutable;
  }
  Object.freeze(value);
  return immutable;
}

/** Capture all fields, including invalid unknown fields, before sample work can yield. */
export function captureRuntimeElementHeader<T extends object>(element: T): CapturedHeader<T>;
export function captureRuntimeElementHeader<T extends object, K extends keyof T & string>(
  element: T,
  excludedKeys: ReadonlySet<K>,
): (T extends { kind: "stroke" } ? Omit<T, K | "points"> : Omit<T, K>) & Record<string, unknown>;
export function captureRuntimeElementHeader(
  element: object,
  excludedKeys?: ReadonlySet<string>,
): Record<string, unknown>;
export function captureRuntimeElementHeader(
  element: object,
  excludedKeys?: ReadonlySet<string>,
): Record<string, unknown> {
  if (headerProperty(element, "kind") === "text") {
    const steps = captureRuntimeTextElementSteps(element, excludedKeys);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    return step.value;
  }
  const budget: HeaderCopyBudget = { remaining: MAX_HEADER_NODES, ancestors: new Set() };
  assertHeaderRecord(element);
  const header: Record<string, unknown> = {};
  const stroke = headerProperty(element, "kind") === "stroke";
  budget.ancestors.add(element);
  for (const key of boundedHeaderKeys(element, budget.remaining)) {
    const value = headerProperty(element, key);
    if ((stroke && key === "points") || excludedKeys?.has(key)) {
      continue;
    }
    const child = cloneHeaderValue(value, budget, 2);
    Object.defineProperty(header, key, { value: child, enumerable: true, writable: true });
  }
  return header;
}

function cloneHeaderValue(value: unknown, budget: HeaderCopyBudget, depth: number): unknown {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > MAX_JSON_DEPTH) {
    throw new RangeError("Runtime element header exceeds the bounded copy limit.");
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value !== "object") {
    throw new TypeError("Runtime element headers must contain JSON data.");
  }
  if (budget.ancestors.has(value)) {
    throw new TypeError("Runtime element headers must be acyclic.");
  }
  budget.ancestors.add(value);
  const clone = cloneHeaderObject(value, budget, depth);
  budget.ancestors.delete(value);
  return clone;
}

function cloneHeaderObject(value: object, budget: HeaderCopyBudget, depth: number): unknown {
  if (Array.isArray(value) || value instanceof Float64Array) {
    if (value.length > budget.remaining) {
      throw new RangeError("Runtime element header array exceeds the bounded copy limit.");
    }
    if (Array.isArray(value)) {
      assertHeaderArray(value);
    }
    const clone: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child =
        value instanceof Float64Array ? value[index] : headerProperty(value, String(index));
      clone.push(cloneHeaderValue(child, budget, depth + 1));
    }
    if (!(value instanceof Float64Array)) {
      return clone;
    }
    if (!clone.every((entry) => typeof entry === "number")) {
      throw new TypeError("Invalid numeric header.");
    }
    return new Float64Array(clone);
  }
  assertHeaderRecord(value);
  const clone: Record<string, unknown> = {};
  for (const key of boundedHeaderKeys(value, budget.remaining)) {
    const child = cloneHeaderValue(headerProperty(value, key), budget, depth + 1);
    Object.defineProperty(clone, key, { value: child, enumerable: true, writable: true });
  }
  return clone;
}

function assertHeaderRecord(value: object): asserts value is Record<string, unknown> {
  if (!hasPlainJsonRecordPrototype(value)) {
    throw new TypeError("Runtime element headers must use plain JSON object prototypes.");
  }
}

function boundedHeaderKeys(value: object, maximum: number): string[] {
  let entries = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      continue;
    }
    entries += 1;
    if (entries > maximum) {
      throw new RangeError("Runtime element header exceeds the bounded copy limit.");
    }
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError("Runtime element headers must not contain symbol properties.");
  }
  const keys = Object.getOwnPropertyNames(value);
  if (keys.length > maximum) {
    throw new RangeError("Runtime element header exceeds the bounded copy limit.");
  }
  return keys;
}

function headerProperty(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) {
    return undefined;
  }
  if (!("value" in descriptor) || !descriptor.enumerable) {
    throw new TypeError("Runtime element header properties must be enumerable data values.");
  }
  return descriptor.value;
}

function assertHeaderArray(value: unknown[]): void {
  const keys = boundedHeaderKeys(value, value.length + 1);
  if (keys.length !== value.length + 1 || !keys.includes("length")) {
    throw new TypeError("Runtime element header arrays must contain dense indexed values only.");
  }
  for (const key of keys) {
    if (key !== "length" && !/^(?:0|[1-9][0-9]*)$/.test(key)) {
      throw new TypeError("Runtime element header arrays must contain indexed values only.");
    }
  }
}

export function copyStrokeSamplesToRuntimeSteps(
  points: SampleSource,
  samplesPerStep = DEFAULT_SAMPLE_COPY_STEP,
): Generator<void, Float64Array> {
  const length = assertSampleCopyInput(points, samplesPerStep);
  return copySampleBufferSteps(points, length, samplesPerStep * 3, "runtime");
}

/** The result has no mutable aliases and carries private JSON-tree preparation proof. */
export function copyStrokeSamplesToImmutableJsonSteps(points: unknown): Generator<void, number[]> {
  if (!Array.isArray(points) && !(points instanceof Float64Array)) {
    throw new TypeError("Stroke samples must be an array or Float64Array.");
  }
  return copyImmutableJsonSampleSteps(points);
}

/** The expected buffer must be exclusively owned and immutable throughout consumption. */
export function stageStrokeSamplesSteps(
  points: SampleSource,
  expected?: SampleSource,
  samplesPerStep = DEFAULT_SAMPLE_COPY_STEP,
): Generator<void, SampleSource> {
  const length = assertSampleCopyInput(points, samplesPerStep);
  if (points === expected) {
    return returnOwnedSamples(points);
  }
  if (
    expected?.length !== length ||
    points instanceof Float64Array !== expected instanceof Float64Array
  ) {
    return copySampleBufferSteps(
      points,
      length,
      samplesPerStep * 3,
      points instanceof Float64Array ? "runtime" : "json",
    );
  }
  return compareAndStageSamples(points, expected, samplesPerStep * 3);
}

function* returnOwnedSamples(points: SampleSource): Generator<void, SampleSource> {
  yield* [];
  return points;
}

function* compareAndStageSamples(
  points: SampleSource,
  expected: SampleSource,
  valuesPerStep: number,
): Generator<void, SampleSource> {
  const { length } = expected;
  for (let start = 0; start < length; start += valuesPerStep) {
    const end = Math.min(length, start + valuesPerStep);
    const difference = compareSampleRange(points, expected, start, end);
    if (difference !== undefined) {
      return yield* stageDifferentSamples(points, expected, difference, valuesPerStep);
    }
    yield;
  }
  yield* assertSampleArrayKeysSteps(points, valuesPerStep);
  return expected;
}

function* stageDifferentSamples(
  points: SampleSource,
  expected: SampleSource,
  difference: { index: number; value: number },
  valuesPerStep: number,
): Generator<void, SampleBuffer> {
  const { length } = expected;
  const candidate = allocateSampleCopy(length, points instanceof Float64Array);
  candidate[difference.index] = difference.value;
  for (let start = 0; start < difference.index; start += valuesPerStep) {
    copySampleRange(expected, candidate, start, Math.min(difference.index, start + valuesPerStep));
    yield;
  }
  for (let start = difference.index + 1; start < length; start += valuesPerStep) {
    copySampleRange(points, candidate, start, Math.min(length, start + valuesPerStep));
    yield;
  }
  yield* assertSampleArrayKeysSteps(points, valuesPerStep);
  return candidate;
}

/** The source header and point reference are captured when called, before the first next(). */
export function copyRuntimeElementSteps<T extends object>(
  element: T,
  ownedPoints?: SampleSource,
  ownedText?: object,
): Generator<void, T>;
export function copyRuntimeElementSteps(
  element: object,
  ownedPoints?: SampleSource,
  ownedText?: object,
): Generator<void, object> {
  if (headerProperty(element, "kind") === "text") {
    return captureRuntimeTextElementSteps(
      element,
      undefined,
      reusableTextValues(element, ownedText),
    );
  }
  const header = captureRuntimeElementHeader(element);
  if (header.kind !== "stroke") {
    return returnHeader(header);
  }
  const points = headerProperty(element, "points");
  if (!Array.isArray(points) && !(points instanceof Float64Array)) {
    throw new TypeError("Invalid stroke sample buffer.");
  }
  return finishStrokeHeader(header, stageStrokeSamplesSteps(points, ownedPoints));
}

export function captureRuntimeHeaderSteps<T extends object>(
  element: T,
): Generator<void, CapturedHeader<T>>;
export function* captureRuntimeHeaderSteps(element: object): Generator<void, object> {
  if (headerProperty(element, "kind") === "text") {
    return yield* captureRuntimeTextElementSteps(element);
  }
  return captureRuntimeElementHeader(element);
}

/** The caller retains an unchanged candidate until staging completes or is cancelled. */
export function captureRuntimeTextElementSteps<T extends object>(
  element: T,
): Generator<void, T & Record<string, unknown>>;
export function captureRuntimeTextElementSteps(
  element: object,
  excludedKeys?: ReadonlySet<string>,
  reusable?: ReadonlySet<object>,
): Generator<void, Record<string, unknown>>;
export function* captureRuntimeTextElementSteps(
  element: object,
  excludedKeys?: ReadonlySet<string>,
  reusable?: ReadonlySet<object>,
): Generator<void, Record<string, unknown>> {
  const progress = { nodes: 0, ancestors: new Set<object>(), reusable };
  const value = yield* cloneTextValueSteps(element, progress, 1, excludedKeys);
  if (!value || typeof value !== "object") {
    throw new TypeError("Expected text element.");
  }
  assertHeaderRecord(value);
  return value;
}

function* cloneTextValueSteps(
  value: unknown,
  progress: { nodes: number; ancestors: Set<object>; reusable?: ReadonlySet<object> | undefined },
  depth: number,
  excludedKeys?: ReadonlySet<string>,
): Generator<void, unknown> {
  progress.nodes += 1;
  if (progress.nodes > MAX_TEXT_HEADER_NODES || depth > MAX_JSON_DEPTH) {
    throw new RangeError("Text element exceeds the bounded copy limit.");
  }
  if (progress.nodes % DEFAULT_SAMPLE_COPY_STEP === 0) {
    yield;
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (typeof value !== "object") {
    throw new TypeError("Text elements must contain JSON data.");
  }
  if (progress.reusable?.has(value)) {
    return value;
  }
  if (progress.ancestors.has(value)) {
    throw new TypeError("Text elements must be acyclic.");
  }
  progress.ancestors.add(value);
  if (Array.isArray(value)) {
    if (value.length > MAX_TEXT_HEADER_NODES - progress.nodes) {
      throw new RangeError("Text array exceeds the bounded copy limit.");
    }
    yield* assertTextArraySteps(value);
    const clone: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      clone.push(
        yield* cloneTextValueSteps(headerProperty(value, String(index)), progress, depth + 1),
      );
    }
    progress.ancestors.delete(value);
    return clone;
  }
  assertHeaderRecord(value);
  const clone: Record<string, unknown> = {};
  for (const key of boundedHeaderKeys(
    value,
    Math.min(MAX_HEADER_NODES, MAX_TEXT_HEADER_NODES - progress.nodes),
  )) {
    if (excludedKeys?.has(key)) {
      continue;
    }
    const child = yield* cloneTextValueSteps(headerProperty(value, key), progress, depth + 1);
    Object.defineProperty(clone, key, { value: child, enumerable: true, writable: true });
  }
  progress.ancestors.delete(value);
  return clone;
}

function reusableTextValues(
  element: object,
  owned: object | undefined,
): ReadonlySet<object> | undefined {
  if (owned === undefined || headerProperty(owned, "kind") !== "text") {
    return undefined;
  }
  const reusable = new Set<object>();
  for (const key of ["layout", "ranges", "paragraphs"]) {
    const value = headerProperty(element, key);
    if (
      value !== null &&
      typeof value === "object" &&
      value === headerProperty(owned, key) &&
      Object.isFrozen(value)
    ) {
      reusable.add(value);
    }
  }
  return reusable;
}

function* assertTextArraySteps(value: unknown[]): Generator<void, void> {
  const keys = Object.getOwnPropertyNames(value);
  if (keys.length !== value.length + 1 || Object.getOwnPropertySymbols(value).length !== 0) {
    throw new TypeError("Text arrays must contain dense indexed values only.");
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    if (key !== "length" && (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
      throw new TypeError("Text arrays must contain indexed values only.");
    }
    if ((index + 1) % DEFAULT_SAMPLE_COPY_STEP === 0) {
      yield;
    }
  }
}

function* returnHeader(header: Record<string, unknown>): Generator<void, object> {
  yield* [];
  return header;
}

function* finishStrokeHeader(
  header: Record<string, unknown>,
  samples: Generator<void, SampleSource>,
): Generator<void, object> {
  header.points = yield* samples;
  return header;
}

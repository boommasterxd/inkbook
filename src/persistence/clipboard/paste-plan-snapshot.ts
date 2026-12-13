import {
  CLIPBOARD_SCHEMA_LIMITS,
  type FontResourceV2,
  type ImageResourceV3,
  type PointV1,
} from "../../domain/schema/public";
import type { PastePlan, PasteRepeatState } from "./types";
import { captureRuntimeElementHeader } from "../../domain/elements/runtime-element-copy";

const capturedPlans = new WeakSet<PastePlan>();

function ownValue<T extends object, K extends keyof T>(value: T, key: K): T[K] {
  const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError("Paste plan fields must be own data properties.");
  }
  return descriptor.value;
}

function boundedArray<T>(value: readonly T[], limit = CLIPBOARD_SCHEMA_LIMITS.elements): T[] {
  if (!Array.isArray(value) || value.length > limit) {
    throw new RangeError("Paste plan array exceeds the element limit.");
  }
  const captured: T[] = [];
  for (let index = 0; index < value.length; index += 1) {
    captured.push(ownValue<readonly T[], number>(value, index));
  }
  return captured;
}

function captureIds(value: readonly string[] | undefined): readonly string[] {
  if (value === undefined) {
    throw new TypeError("Paste plan IDs are required.");
  }
  const ids = boundedArray(value);
  if (!ids.every((id): id is string => typeof id === "string")) {
    throw new TypeError("Paste plan IDs must be strings.");
  }
  return Object.freeze(ids);
}

function capturePoint(value: PointV1): PointV1 {
  if (value === null || typeof value !== "object") {
    throw new TypeError("Paste translation must be a point.");
  }
  const x = ownValue(value, "x");
  const y = ownValue(value, "y");
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    throw new TypeError("Paste translation must be finite.");
  }
  return Object.freeze({ x, y });
}

function captureRepeat(value: PasteRepeatState): PasteRepeatState {
  if (value === null || typeof value !== "object") {
    throw new TypeError("Invalid paste repetition.");
  }
  const fingerprint = ownValue(value, "fingerprint");
  const pasteCount = ownValue(value, "pasteCount");
  if (
    typeof fingerprint !== "string" ||
    typeof pasteCount !== "number" ||
    !Number.isSafeInteger(pasteCount) ||
    pasteCount < 1
  ) {
    throw new TypeError("Invalid paste repetition.");
  }
  return Object.freeze({ fingerprint, pasteCount });
}

function captureTimestamp(plan: PastePlan): number {
  const timestamp = ownValue(plan, "commandTimestamp");
  const insertAtBandFront: unknown = ownValue(plan, "insertAtBandFront");
  if (
    typeof timestamp !== "number" ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    ownValue(plan, "activateTool") !== "select" ||
    insertAtBandFront !== true
  ) {
    throw new TypeError("Invalid paste command.");
  }
  return timestamp;
}

/** Capture the plan wrapper before any scheduler or Store-preparation suspension. */
export function capturePastePlan(plan: PastePlan): PastePlan | null {
  if (capturedPlans.has(plan)) {
    return plan;
  }
  try {
    const elements = boundedArray(ownValue(plan, "elements"));
    if (
      !elements.every(
        (element) => element !== null && typeof element === "object" && !Array.isArray(element),
      )
    ) {
      return null;
    }
    const captured: PastePlan = Object.freeze({
      elements: Object.freeze(elements),
      ...captureFontResources(plan),
      ...captureImageResources(plan),
      ...(Object.getOwnPropertyDescriptor(plan, "imageIds") === undefined
        ? {}
        : { imageIds: captureIds(ownValue(plan, "imageIds")) }),
      selectedIds: captureIds(ownValue(plan, "selectedIds")),
      contentIds: captureIds(ownValue(plan, "contentIds")),
      highlightIds: captureIds(ownValue(plan, "highlightIds")),
      translation: capturePoint(ownValue(plan, "translation")),
      repeatState: captureRepeat(ownValue(plan, "repeatState")),
      commandTimestamp: captureTimestamp(plan),
      activateTool: "select",
      insertAtBandFront: true,
    });
    capturedPlans.add(captured);
    return captured;
  } catch {
    return null;
  }
}

function captureFontResources(plan: PastePlan): Pick<PastePlan, "fontResources"> {
  if (Object.getOwnPropertyDescriptor(plan, "fontResources") === undefined) {
    return {};
  }
  const source = ownValue(plan, "fontResources");
  if (!Array.isArray(source) || source.length > 64) {
    throw new RangeError("Too many font resources.");
  }
  const resources = boundedArray(source, 64).map(captureFontResource);
  return { fontResources: Object.freeze(resources) };
}

/** Admission validates binary content cooperatively; this boundary only captures owned headers. */
function captureFontResource(source: FontResourceV2): FontResourceV2 {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    throw new TypeError("Font resources must be records.");
  }
  const keys = Object.keys(source);
  if (keys.length > 9) {
    throw new RangeError("Font resource headers exceed their limit.");
  }
  const resource = captureRuntimeElementHeader(source);
  if (typeof resource.data !== "string" || resource.data.length > 8 * 1024 * 1024) {
    throw new RangeError("Font data exceeds its limit.");
  }
  if (resource.weightRange !== undefined) {
    const range = boundedArray(resource.weightRange);
    const [minimum, maximum] = range;
    if (range.length !== 2 || typeof minimum !== "number" || typeof maximum !== "number") {
      throw new RangeError("Invalid font weight range.");
    }
    return Object.freeze({ ...resource, weightRange: Object.freeze([minimum, maximum] as const) });
  }
  return Object.freeze(resource);
}

function captureImageResources(plan: PastePlan): Pick<PastePlan, "imageResources"> {
  if (Object.getOwnPropertyDescriptor(plan, "imageResources") === undefined) {
    return {};
  }
  const source = ownValue(plan, "imageResources");
  if (!Array.isArray(source) || source.length > 128) {
    throw new RangeError("Too many image resources.");
  }
  const resources = boundedArray<ImageResourceV3>(source, 128).map((resource) => {
    if (resource === null || typeof resource !== "object") {
      throw new TypeError("Invalid image resource.");
    }
    const keys = Object.keys(resource);
    if (keys.length !== 5) {
      throw new TypeError("Invalid image resource header.");
    }
    const captured = captureRuntimeElementHeader(resource);
    if (typeof captured.data !== "string" || captured.data.length > 12 * 1024 * 1024) {
      throw new RangeError("Image data exceeds its limit.");
    }
    return Object.freeze(captured);
  });
  return { imageResources: Object.freeze(resources) };
}

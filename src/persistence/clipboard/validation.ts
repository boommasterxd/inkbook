import {
  type AggregateCounts,
  hasClipboardConnectionCycle,
  validateClipboardConnections,
} from "./clipboard-connections";
import {
  CLIPBOARD_SCHEMA_LIMITS,
  type ClipboardElementBodyV1,
  type InkClipboardV1,
  type InkElementV1,
} from "../../domain/schema/public";
import {
  type ClipboardResourceSelection,
  validateClipboardResourcesSteps,
} from "./resource-validation";
import type { ClipboardResult, ElementBounds } from "./types";
import { MAX_ELEMENT_CELLS, spatialCellMembershipCount } from "../../domain/spatial/index";
import { RENDER_BANDS, renderBandOf } from "../../domain/commands/render-bands";
import {
  validateInkElementV1Steps,
  validateRuntimeInkElementV1Steps,
} from "../../domain/schema/element-validation";
import { calculateElementBoundsSteps } from "../../domain/geometry/bounds";
import { createClipboardBody } from "./element-body";
import { hasMeasuredTextInkBounds } from "../../domain/schema/snapshot-version";

type UnknownRecord = Record<string, unknown>;
const validatedBounds = new WeakMap<InkClipboardV1, readonly ElementBounds[]>();

export const getValidatedClipboardBounds = (
  payload: InkClipboardV1,
): readonly ElementBounds[] | null => validatedBounds.get(payload) ?? null;

const failure = (message: string): ClipboardResult<never> => ({
  ok: false,
  error: { code: "invalid-schema", message },
});

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (record: UnknownRecord, keys: readonly string[]): boolean => {
  const actual = Object.keys(record);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
};

const placeholderUuid = (index: number): string =>
  `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

function* remapClipboardBodySteps(
  body: unknown,
  id: string,
  clipIds: ReadonlyMap<string, string>,
  allowRuntimeStrokeBuffers: boolean,
  nodesPerStep: number,
  samplesPerStep: number,
): Generator<boolean | void, ClipboardResult<InkElementV1>> {
  if (!isRecord(body)) {
    return failure("Clipboard element body must be an object.");
  }
  if ("id" in body || "createdAt" in body) {
    return failure("Clipboard element body must not contain document identity fields.");
  }
  if (body.kind !== "line" && body.kind !== "arrow") {
    const validate = allowRuntimeStrokeBuffers
      ? validateRuntimeInkElementV1Steps
      : validateInkElementV1Steps;
    const validation = yield* validate(
      { ...body, id, createdAt: 0 },
      { limits: CLIPBOARD_SCHEMA_LIMITS },
      nodesPerStep,
      samplesPerStep,
    );
    return validation.ok
      ? { ok: true, value: validation.value }
      : failure(validation.error.message);
  }
  const remapConnection = (value: unknown): ClipboardResult<unknown> => {
    if (value === null) {
      return { ok: true, value: null };
    }
    if (!isRecord(value) || !hasExactKeys(value, ["targetClipId", "anchor"])) {
      return failure("Clipboard endpoint connection is invalid.");
    }
    if (typeof value.targetClipId !== "string") {
      return failure("Connection targetClipId is invalid.");
    }
    const targetId = clipIds.get(value.targetClipId);
    if (targetId === undefined) {
      return failure("Clipboard connection target does not exist.");
    }
    return { ok: true, value: { targetId, anchor: value.anchor } };
  };
  const start = remapConnection(body.startConnection);
  if (!start.ok) {
    return start;
  }
  const end = remapConnection(body.endConnection);
  if (!end.ok) {
    return end;
  }
  const {
    startConnection: _startConnection,
    endConnection: _endConnection,
    ...identityFree
  } = body;
  const validation = yield* validateInkElementV1Steps(
    { ...identityFree, id, createdAt: 0, startConnection: start.value, endConnection: end.value },
    { limits: CLIPBOARD_SCHEMA_LIMITS },
    nodesPerStep,
    samplesPerStep,
  );
  return validation.ok ? { ok: true, value: validation.value } : failure(validation.error.message);
}

interface ValidatedEntry {
  clipId: string;
  body: ClipboardElementBodyV1;
  element: InkElementV1;
  spatial?: ClipboardStrokeFacts["spatial"];
}

export interface ClipboardStrokeFacts {
  readonly element: Extract<InkElementV1, { kind: "stroke" }>;
  readonly spatial: {
    readonly bounds: ElementBounds;
    readonly spatialMemberships: number;
    readonly spatialOverflow: number;
  };
}

type RuntimeValidation = ClipboardResourceSelection & {
  readonly strokes?: ReadonlyMap<unknown, ClipboardStrokeFacts>;
};

function* clipboardIdentitiesSteps(
  entries: unknown[],
  allowRuntimeSamples: boolean,
): Generator<
  void,
  ClipboardResult<{
    readonly byClipId: Map<string, string>;
    readonly byDocumentId: Map<string, string>;
  }>
> {
  if (entries.length === 0 || entries.length > CLIPBOARD_SCHEMA_LIMITS.elements) {
    return failure("Clipboard element count is outside the supported range.");
  }
  const clipIds = new Map<string, string>();
  const documentIds = new Map<string, string>();
  let strokes = 0;
  let points = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isRecord(entry) || !hasExactKeys(entry, ["clipId", "element"])) {
      return failure("Clipboard element wrapper is invalid.");
    }
    if (
      typeof entry.clipId !== "string" ||
      entry.clipId.length === 0 ||
      clipIds.has(entry.clipId)
    ) {
      return failure("Clipboard clipId values must be non-empty and unique.");
    }
    const id = placeholderUuid(index);
    clipIds.set(entry.clipId, id);
    documentIds.set(id, entry.clipId);
    if (isRecord(entry.element) && entry.element.kind === "stroke") {
      strokes += 1;
      const samples = entry.element.points;
      if (Array.isArray(samples) || (allowRuntimeSamples && samples instanceof Float64Array)) {
        points += samples.length / 3;
      }
      if (
        strokes > CLIPBOARD_SCHEMA_LIMITS.strokes ||
        points > CLIPBOARD_SCHEMA_LIMITS.strokePoints
      ) {
        return failure("Clipboard stroke limits are exceeded.");
      }
    }
    yield;
  }
  return { ok: true, value: { byClipId: clipIds, byDocumentId: documentIds } };
}

function* validateEntriesSteps(
  entries: unknown[],
  runtime: RuntimeValidation | undefined,
  nodesPerStep: number,
  samplesPerStep: number,
): Generator<boolean | void, ClipboardResult<ValidatedEntry[]>> {
  const identities = yield* clipboardIdentitiesSteps(entries, runtime !== undefined);
  if (!identities.ok) {
    return identities;
  }
  const { byClipId, byDocumentId } = identities.value;
  const validated: ValidatedEntry[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.clipId !== "string") {
      return failure("Clipboard element wrapper is invalid.");
    }
    const { clipId, element: body } = entry;
    const id = byClipId.get(clipId);
    if (id === undefined) {
      return failure("Clipboard clipId values must be non-empty and unique.");
    }
    const retained = runtime?.strokes?.get(body);
    if (retained !== undefined) {
      // The encoder binds its own identity-free body to the exact canonical worker record.
      // File and clipboard stroke coordinates and per-stroke sample limits are identical.
      validated.push({
        clipId,
        body: createClipboardBody(retained.element, byDocumentId),
        element: retained.element,
        spatial: retained.spatial,
      });
      yield;
      continue;
    }
    const element = yield* remapClipboardBodySteps(
      body,
      id,
      byClipId,
      runtime !== undefined,
      nodesPerStep,
      samplesPerStep,
    );
    if (!element.ok) {
      return element;
    }
    validated.push({
      clipId,
      body: createClipboardBody(element.value, byDocumentId, true),
      element: element.value,
    });
    yield;
  }
  return { ok: true, value: validated };
}

function* validateAggregateLimitsSteps(
  entries: readonly ValidatedEntry[],
  samplesPerStep: number,
): Generator<boolean | void, ClipboardResult<readonly ElementBounds[]>> {
  if (hasClipboardConnectionCycle(entries)) {
    return failure("Clipboard linear endpoint connections must not contain self-links or cycles.");
  }
  const counts: AggregateCounts = {
    endpoints: 0,
    fanout: new Map(),
  };
  const elements = new Map(entries.map(({ clipId, element }) => [clipId, element]));
  const bounds: ElementBounds[] = [];
  let cellMemberships = 0;
  let overflowElements = 0;
  for (const { body, element, spatial } of entries) {
    if (body.kind === "line" || body.kind === "arrow") {
      const connectionValidation = validateClipboardConnections(body, elements, counts);
      if (!connectionValidation.ok) {
        return connectionValidation;
      }
    }
    if (spatial !== undefined) {
      bounds.push(spatial.bounds);
      cellMemberships += spatial.spatialMemberships;
      overflowElements += spatial.spatialOverflow;
      yield;
      continue;
    }
    const steps = calculateElementBoundsSteps(element, samplesPerStep);
    let bound = steps.next();
    while (!bound.done) {
      yield true;
      bound = steps.next();
    }
    const elementBounds = bound.value;
    bounds.push(elementBounds);
    const memberships = spatialCellMembershipCount(elementBounds);
    if (memberships > MAX_ELEMENT_CELLS) {
      overflowElements += 1;
    } else {
      cellMemberships += memberships;
    }
    yield;
  }
  if (
    cellMemberships > CLIPBOARD_SCHEMA_LIMITS.spatialIndexCellMemberships ||
    overflowElements > CLIPBOARD_SCHEMA_LIMITS.spatialIndexOverflowElements
  ) {
    return failure("Clipboard spatial-index capacity limits are exceeded.");
  }
  return { ok: true, value: bounds };
}

const hasValidRenderBandOrder = (entries: readonly ValidatedEntry[]): boolean => {
  let previousBand = -1;
  for (const { element } of entries) {
    const band = RENDER_BANDS.indexOf(renderBandOf(element));
    if (band < previousBand) {
      return false;
    }
    previousBand = band;
  }
  return true;
};

function* validateClipboardPayloadSteps(
  value: unknown,
  runtime: RuntimeValidation | undefined,
  nodesPerStep: number,
  samplesPerStep: number,
): Generator<boolean | void, ClipboardResult<InkClipboardV1>> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "format",
      "version",
      "elements",
      ...(value.fontResources === undefined ? [] : ["fontResources"]),
      ...(value.imageResources === undefined ? [] : ["imageResources"]),
    ])
  ) {
    return failure("Clipboard payload root does not match InkClipboardV1.");
  }
  if (
    value.format !== "inkbook-elements" ||
    (value.version !== 1 &&
      value.version !== 2 &&
      value.version !== 3 &&
      value.version !== 4 &&
      value.version !== 5) ||
    !Array.isArray(value.elements)
  ) {
    return failure("Clipboard payload discriminator or version is invalid.");
  }
  const entries = yield* validateEntriesSteps(
    value.elements,
    runtime,
    nodesPerStep,
    samplesPerStep,
  );
  if (!entries.ok) {
    return entries;
  }
  const versions = validateClipboardElementVersions(entries.value, value.version);
  if (!versions.ok) {
    return versions;
  }
  const resources = yield* validateClipboardResourcesSteps(
    {
      version: value.version,
      imageResources: value.imageResources,
      fontResources: value.fontResources,
    },
    entries.value.map(({ element }) => element),
    runtime ?? {},
  );
  if (!resources.ok) {
    return resources;
  }
  if (!hasValidRenderBandOrder(entries.value)) {
    return failure("Clipboard elements violate fixed render-band order.");
  }
  const limits = yield* validateAggregateLimitsSteps(entries.value, samplesPerStep);
  if (!limits.ok) {
    return limits;
  }
  const payload: InkClipboardV1 = {
    format: value.format,
    version: value.version,
    elements: entries.value.map(({ clipId, body }) => ({ clipId, element: body })),
    ...resources.value,
  };
  validatedBounds.set(payload, limits.value);
  return { ok: true, value: payload };
}

function validateClipboardElementVersions(
  entries: readonly ValidatedEntry[],
  version: number,
): ClipboardResult<void> {
  if (version >= 5) {
    return { ok: true, value: undefined };
  }
  let locked = false;
  let measuredText = false;
  for (const { element } of entries) {
    locked ||= element.locked === true;
    measuredText ||= hasMeasuredTextInkBounds(element);
  }
  if (version < 4 && locked) {
    return failure("Locked elements require clipboard version 4.");
  }
  if (measuredText) {
    return failure("Measured text ink bounds require clipboard version 5.");
  }
  return { ok: true, value: undefined };
}

function validateClipboardPayloadInternal(
  value: unknown,
  allowRuntimeStrokeBuffers: boolean,
): ClipboardResult<InkClipboardV1> {
  const steps = validateClipboardPayloadSteps(
    value,
    allowRuntimeStrokeBuffers ? {} : undefined,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

export async function validateClipboardPayloadSliced(
  value: unknown,
  checkpoint: () => Promise<void> | undefined,
  nodeLimit: number,
  sampleLimit: number,
  runtime?: RuntimeValidation,
): Promise<ClipboardResult<InkClipboardV1>> {
  const steps = validateClipboardPayloadSteps(value, runtime, nodeLimit * 3, sampleLimit);
  let step = steps.next();
  let visited = 0;
  while (!step.done) {
    visited += 1;
    if (step.value === true || visited % nodeLimit === 0) {
      const pending = checkpoint();
      if (pending !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        await pending;
      }
    }
    step = steps.next();
  }
  const pending = checkpoint();
  if (pending !== undefined) {
    await pending;
  }
  return step.value;
}

export const validateClipboardPayload = (value: unknown): ClipboardResult<InkClipboardV1> =>
  validateClipboardPayloadInternal(value, false);

export const validateRuntimeClipboardPayload = (value: unknown): ClipboardResult<InkClipboardV1> =>
  validateClipboardPayloadInternal(value, true);

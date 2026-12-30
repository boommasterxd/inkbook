import type { ElementRecord, StoreSliceScheduler } from "../types";
import type {
  ElementReplacementPlan,
  ElementReplacementSource,
  PreparedReplacementRecords,
} from "./replacement-types";
import type { InkElementV1, PointV1, StrokeElementV1 } from "../../schema/public";
import {
  ReplacementCheckpoint,
  cancelled,
  countedIndexScheduler,
  yieldWhenRequested,
} from "./replacement-scheduler";

import {
  assignRecordVersions,
  createOwnedReplacementRecordSteps,
  createOwnedTranslatedReplacementRecord,
} from "../records/record-factory";
import { classifyReplacementSteps, elementsEqualSteps } from "../records/element-comparison";
import {
  inferStoredStrokeTranslation,
  isStoredStrokeTransform,
} from "../../elements/stroke-replacement-proof";
import { MutationPreparationScheduler } from "../mutations/mutation-preparation-scheduler";
import { assertReplacementIdentity } from "../records/replacement-validation";
import { requireElementRecord } from "../records/record-access";
import { stageStrokeTransform } from "../../elements/staged-stroke-transform";

const GEOMETRY_DOMAINS = Object.freeze(["geometry"] as const);

export async function planCanonicalStrokeReplacement(
  source: ElementReplacementSource,
  replacements: readonly InkElementV1[],
  scheduler: StoreSliceScheduler,
): Promise<ElementReplacementPlan | "cancelled" | CanonicalFallback | null> {
  const detection = await detectCanonicalBatch(source, replacements, scheduler);
  if (detection === "cancelled" || detection.status === "fallback") {
    return detection;
  }
  const geometryVersion = nextVersion(source.geometryVersion);
  const indexScheduler = countedIndexScheduler(scheduler);
  const work = new MutationPreparationScheduler(indexScheduler);
  const prepared = await work.run(prepareRecords(source, detection.replacements, geometryVersion));
  if (prepared === "cancelled") {
    return prepared;
  }
  let { yields } = detection;
  const indexPatch = await source.spatialIndex.prepareReplacementsTimeSliced(
    prepared.spatialReplacements,
    indexScheduler,
  );
  if (indexPatch === "cancelled") {
    return indexPatch;
  }
  yields += indexScheduler.yields;
  const capacityPatch = source.capacity.prepareUnchanged();
  const admissionCheckpoint = yieldWhenRequested(scheduler);
  const admission =
    admissionCheckpoint === 0 || admissionCheckpoint === "cancelled"
      ? admissionCheckpoint
      : await admissionCheckpoint;
  if (admission === "cancelled") {
    return admission;
  }
  yields += admission;
  return finishPlan(source, prepared, geometryVersion, indexPatch, capacityPatch, yields);
}

export interface CanonicalFallback {
  readonly status: "fallback";
  readonly yields: number;
}

interface CanonicalDetection {
  readonly status: "canonical";
  readonly yields: number;
  readonly replacements: readonly StrokeDraft[];
}

interface StrokeDraft {
  readonly current: ElementRecord;
  readonly replacement: StrokeElementV1;
  readonly translation?: PointV1;
  readonly retained?: ElementRecord;
}

/** Freehand strokes have no connection endpoints or dependants. Preserve their sample count. */
function geometryDraft(
  current: ElementRecord,
  replacement: InkElementV1,
  retained: ElementRecord | undefined,
): StrokeDraft | null {
  const before = current.element;
  if (before.kind !== "stroke" || replacement.kind !== "stroke") {
    return null;
  }
  if (retained !== undefined) {
    return before.style === replacement.style &&
      before.tool === replacement.tool &&
      before.locked === replacement.locked &&
      before.points.length === replacement.points.length
      ? { current, replacement, retained }
      : null;
  }
  if (isStoredStrokeTransform(before, replacement)) {
    return before.points.length === replacement.points.length ? { current, replacement } : null;
  }
  const proof = inferStoredStrokeTranslation(before, replacement);
  return proof?.source === before ? { current, replacement, translation: proof.translation } : null;
}

async function detectCanonicalBatch(
  source: ElementReplacementSource,
  replacements: readonly InkElementV1[],
  scheduler: StoreSliceScheduler,
): Promise<CanonicalDetection | "cancelled" | CanonicalFallback> {
  const ids = new Set<string>();
  const staged: StrokeDraft[] = [];
  const work = new ReplacementCheckpoint(scheduler);
  for (const replacement of replacements) {
    if (cancelled(scheduler)) {
      return "cancelled";
    }
    if (ids.has(replacement.id)) {
      throw new RangeError(`Duplicate replacement ID: ${replacement.id}`);
    }
    ids.add(replacement.id);
    const current = requireElementRecord(source.records, replacement.id);
    const draft = geometryDraft(current, replacement, source.history.retainedRecord(replacement));
    if (draft === null) {
      return { status: "fallback", yields: work.yields };
    }
    assertReplacementIdentity(current.element, replacement);
    staged.push(draft);
    const checkpoint = work.checkpoint();
    // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
    if (checkpoint === false || (checkpoint !== true && !(await checkpoint))) {
      return "cancelled";
    }
  }
  return { status: "canonical", yields: work.yields, replacements: Object.freeze(staged) };
}

function* prepareRecords(
  source: ElementReplacementSource,
  replacements: readonly StrokeDraft[],
  geometryVersion: number,
): Generator<void | boolean, PreparedReplacementRecords> {
  const historyBuilder = source.history.createBuilder();
  const prepared: Omit<PreparedReplacementRecords, "history"> = {
    capacityPreviousRecords: [],
    capacityRecords: [],
    changes: [],
    records: [],
    spatialReplacements: [],
    yields: 0,
  };
  for (const draft of replacements) {
    const { current } = draft;
    const record = yield* prepareStrokeRecord(draft, geometryVersion);
    if (record === null) {
      yield;
      continue;
    }
    source.capacity.validateReplacementBounds(record);
    prepared.records.push(record);
    historyBuilder.append(current, record);
    prepared.spatialReplacements.push({ bounds: record.bounds, id: record.element.id });
    prepared.changes.push(
      Object.freeze({
        after: record,
        before: current,
        domains: GEOMETRY_DOMAINS,
        id: record.element.id,
      }),
    );
    yield;
  }
  return { ...prepared, history: historyBuilder.finish() };
}

function* prepareStrokeRecord(
  { current, replacement, retained, translation }: StrokeDraft,
  version: number,
): Generator<void | boolean, ElementRecord | null> {
  const { element, paintVersion } = current;
  if (translation !== undefined) {
    return translation.x === 0 && translation.y === 0
      ? null
      : createOwnedTranslatedReplacementRecord(
          replacement,
          current,
          version,
          paintVersion,
          translation,
        );
  }
  const staged =
    retained === undefined ? yield* stageStrokeTransform(element, replacement)! : replacement;
  if (element.kind !== "stroke" || staged.points.length !== element.points.length) {
    throw new RangeError("Transformed stroke sample count changed during preparation.");
  }
  const domains = yield* classifyReplacementSteps(element, staged);
  if (domains.length === 0 && (yield* elementsEqualSteps(element, staged))) {
    return null;
  }
  if (domains.length !== 1 || domains[0] !== "geometry") {
    throw new RangeError("Replacement changed unsupported record fields.");
  }
  return retained === undefined
    ? yield* createOwnedReplacementRecordSteps(staged, current, version, paintVersion)
    : assignRecordVersions(retained, version, paintVersion);
}

function finishPlan(
  source: ElementReplacementSource,
  prepared: PreparedReplacementRecords,
  geometryVersion: number,
  indexPatch: ElementReplacementPlan["indexPatch"],
  capacityPatch: ElementReplacementPlan["capacityPatch"],
  yields: number,
): ElementReplacementPlan | null {
  if (prepared.changes.length === 0) {
    return null;
  }
  return {
    capacityPatch,
    delta: Object.freeze({
      changes: Object.freeze(prepared.changes),
      dirtyBands: Object.freeze({ image: false, content: false, highlight: false }),
      geometryVersion,
      paintVersion: source.paintVersion,
    }),
    geometryVersion,
    history: prepared.history,
    indexPatch,
    indexVisitCount: prepared.records.length,
    paintVersion: source.paintVersion,
    records: Object.freeze(prepared.records),
    replacementCount: prepared.records.length,
    reversePatches: Object.freeze([]),
    yields,
  };
}

function nextVersion(value: number): number {
  if (value >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("geometryVersion reached Number.MAX_SAFE_INTEGER.");
  }
  return value + 1;
}

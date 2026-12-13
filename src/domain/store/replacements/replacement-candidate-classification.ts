import type {
  DeltaDomain,
  ElementRecord,
  ImmutableInkElement,
  StoreSliceScheduler,
} from "../types";
import {
  assertElementUnlocked,
  elementLockCandidate,
  isElementLockReplacement,
} from "../records/element-lock";
import { assertResolvedConnections, isConnectable } from "../records/connections";
import {
  classifyReplacement,
  classifyReplacementSteps,
  elementsEqual,
  elementsEqualSteps,
} from "../records/element-comparison";
import type { InkElementV1 } from "../../schema/public";
import { MutationPreparationScheduler } from "../mutations/mutation-preparation-scheduler";
import { assertValidReplacementElement } from "../records/replacement-validation";
import { cancelled } from "./replacement-scheduler";
import { inferStoredStrokeTranslation } from "../../elements/stroke-replacement-proof";

export interface ReplacementCandidate {
  readonly current: ElementRecord;
  readonly domains: readonly DeltaDomain[];
  readonly element: InkElementV1;
  readonly retainedRecord?: ElementRecord | undefined;
  readonly owned?: boolean;
}

const CANONICAL_TRANSLATION_DOMAINS = Object.freeze(["geometry"] as const);

export function classifyReplacementDrafts(
  drafts: Map<string, InkElementV1>,
  getRecord: (id: string) => ElementRecord,
  lookup: (id: string) => InkElementV1 | undefined,
  retained: ReadonlyMap<string, ElementRecord> = new Map(),
  protectLocked = false,
): ReplacementCandidate[] {
  const candidates: ReplacementCandidate[] = [];
  for (const [id, element] of drafts) {
    const candidate = classifyCandidate(id, element, getRecord, lookup, retained.get(id));
    if (protectLocked && candidate !== null) {
      assertElementUnlocked(candidate.current.element);
    }
    if (candidate !== null) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

export async function classifyReplacementDraftsTimeSliced(
  drafts: Map<string, InkElementV1>,
  getRecord: (id: string) => ElementRecord,
  lookup: (id: string) => InkElementV1 | undefined,
  scheduler: StoreSliceScheduler,
  retained: ReadonlyMap<string, ElementRecord>,
  protectLocked = false,
): Promise<readonly ReplacementCandidate[] | "cancelled"> {
  const candidates: ReplacementCandidate[] = [];
  const work = new MutationPreparationScheduler(scheduler);
  for (const [id, element] of drafts) {
    if (cancelled(scheduler)) {
      return "cancelled";
    }
    const classification = classifyCandidateTimeSliced(
      getRecord(id),
      element,
      lookup,
      work,
      retained.get(id),
    );
    // oxlint-disable-next-line no-await-in-loop -- Finish this candidate before checking locks and advancing the shared scheduler.
    const candidate = classification instanceof Promise ? await classification : classification;
    if (candidate === "cancelled") {
      return candidate;
    }
    if (protectLocked && candidate !== null) {
      assertElementUnlocked(candidate.current.element);
    }
    if (candidate !== null) {
      candidates.push(candidate);
    }
    // oxlint-disable-next-line no-await-in-loop -- Check admission after each classified draft before processing the next one.
    if (!(work.checkpoint() || (await work.resume()))) {
      return "cancelled";
    }
  }
  return candidates;
}

function classifyCandidateTimeSliced(
  current: ElementRecord,
  element: InkElementV1,
  lookup: (id: string) => ImmutableInkElement | InkElementV1 | undefined,
  work: MutationPreparationScheduler,
  retainedRecord: ElementRecord | undefined,
): ReplacementCandidate | null | "cancelled" | Promise<ReplacementCandidate | null | "cancelled"> {
  const known = classifyKnownReplacement(current, element, retainedRecord);
  if (known !== undefined) {
    return known;
  }
  return work.run(classifyCandidateSteps(current, element, lookup, retainedRecord));
}

function* classifyCandidateSteps(
  current: ElementRecord,
  element: InkElementV1,
  lookup: (id: string) => ImmutableInkElement | InkElementV1 | undefined,
  retainedRecord: ElementRecord | undefined,
): Generator<void | boolean, ReplacementCandidate | null> {
  const domains = yield* classifyReplacementSteps(current.element, element);
  if (domains.length === 0) {
    if (yield* elementsEqualSteps(current.element, element)) {
      return null;
    }
  }
  yield;
  return classifiedCandidate(current, element, domains, lookup, retainedRecord);
}

function classifyCandidate(
  id: string,
  element: InkElementV1,
  getRecord: (id: string) => ElementRecord,
  lookup: (id: string) => ImmutableInkElement | InkElementV1 | undefined,
  retainedRecord: ElementRecord | undefined,
): ReplacementCandidate | null {
  const current = getRecord(id);
  const known = classifyKnownReplacement(current, element, retainedRecord);
  if (known !== undefined) {
    return known;
  }
  const domains = classifyReplacement(current.element, element);
  if (domains.length === 0 && elementsEqual(current.element, element)) {
    return null;
  }
  return classifiedCandidate(current, element, domains, lookup, retainedRecord);
}

function classifyKnownReplacement(
  current: ElementRecord,
  element: InkElementV1,
  retainedRecord: ElementRecord | undefined,
): ReplacementCandidate | null | undefined {
  if (isElementLockReplacement(current.element, element)) {
    return elementLockCandidate(current, element, retainedRecord);
  }
  const translation = canonicalStrokeTranslation(current.element, element);
  if (translation === null) {
    return undefined;
  }
  return translation.x === 0 && translation.y === 0
    ? null
    : { current, domains: CANONICAL_TRANSLATION_DOMAINS, element, retainedRecord };
}

function classifiedCandidate(
  current: ElementRecord,
  element: InkElementV1,
  domains: DeltaDomain[],
  lookup: (id: string) => ImmutableInkElement | InkElementV1 | undefined,
  retainedRecord: ElementRecord | undefined,
): ReplacementCandidate {
  if (domains.length === 0) {
    throw new RangeError("Replacement changed unsupported record fields.");
  }
  if (isConnectable(element)) {
    assertValidReplacementElement(current.element, element);
  }
  assertResolvedConnections(element, lookup);
  return { current, domains: Object.freeze(domains), element, retainedRecord };
}

export function isCanonicalStrokeTranslation(
  current: ImmutableInkElement,
  replacement: InkElementV1,
): boolean {
  return canonicalStrokeTranslation(current, replacement) !== null;
}

function canonicalStrokeTranslation(
  current: ImmutableInkElement,
  replacement: InkElementV1,
): Readonly<{ x: number; y: number }> | null {
  if (current.kind !== "stroke" || replacement.kind !== "stroke") {
    return null;
  }
  const proof = inferStoredStrokeTranslation(current, replacement);
  return proof?.source === current ? proof.translation : null;
}

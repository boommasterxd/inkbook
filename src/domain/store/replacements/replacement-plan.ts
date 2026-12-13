import {
  type ReplacementCandidate,
  type ReplacementPlannerPorts,
  prepareReplacementCandidates,
  prepareReplacementCandidatesTimeSliced,
} from "./replacement-planner";

import {
  getCanonicalStrokeReplacementProof,
  isValidatedInternalStyleReplacement,
} from "../../elements/stroke-replacement-proof";
import type { InkElementV1 } from "../../schema/public";
import type { StoreSliceScheduler } from "../types";
import { immutableReplacementSteps } from "../records/immutability";

export interface ReplacementPlan {
  readonly elements: readonly InkElementV1[];
  readonly replacements: readonly InkElementV1[];
  readonly yields: number;
}

export function prepareReplacementPlan(
  replacements: readonly InkElementV1[],
  ports: ReplacementPlannerPorts,
): ReplacementPlan & { readonly candidates: readonly ReplacementCandidate[] } {
  const candidates: ReplacementCandidate[] = [];
  for (const candidate of prepareReplacementCandidates(replacements, ports)) {
    if (
      candidate.owned === true ||
      candidate.retainedRecord?.element === candidate.element ||
      isValidatedInternalStyleReplacement(candidate.current.element, candidate.element) ||
      getCanonicalStrokeReplacementProof(candidate.element)?.source === candidate.current.element
    ) {
      candidates.push({ ...candidate, owned: true });
      continue;
    }
    const steps = immutableReplacementSteps(candidate.element, candidate.current.element);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    candidates.push({ ...candidate, element: step.value, owned: true });
  }
  const elements = Object.freeze(candidates.map(({ element }) => element));
  const byId = new Map(elements.map((element) => [element.id, element]));
  return {
    candidates,
    elements,
    replacements: Object.freeze(
      replacements.map((element) => byId.get(element.id) ?? ports.getRecord(element.id).element),
    ),
    yields: 0,
  };
}

export async function prepareReplacementPlanTimeSliced(
  replacements: readonly InkElementV1[],
  ports: ReplacementPlannerPorts,
  scheduler: StoreSliceScheduler,
): Promise<ReplacementPlan | "cancelled"> {
  const prepared = await prepareReplacementCandidatesTimeSliced(
    replacements,
    {
      ...ports,
      ...(scheduler.protectLocked === undefined ? {} : { protectLocked: scheduler.protectLocked }),
    },
    scheduler,
  );
  if (prepared === "cancelled") {
    return prepared;
  }
  return {
    elements: Object.freeze(prepared.candidates.map(({ element }) => element)),
    replacements: Object.freeze(explicitFromDrafts(replacements, prepared.drafts)),
    yields: prepared.yields,
  };
}

function explicitFromDrafts(
  requested: readonly InkElementV1[],
  drafts: ReadonlyMap<string, InkElementV1>,
): InkElementV1[] {
  return requested.map(({ id }) => requireDraft(drafts, id));
}

function requireDraft(drafts: ReadonlyMap<string, InkElementV1>, id: string): InkElementV1 {
  const draft = drafts.get(id);
  if (draft === undefined) {
    throw new Error(`Missing explicit replacement draft: ${id}`);
  }
  return draft;
}

import {
  type SelectionArea,
  type SelectionAreaInclusion,
  elementMatchesSelectionAreaSteps,
} from "./query/selection-area";
import type { Bounds } from "../../domain/geometry/public";
import type { InkElementV1 } from "../../domain/schema/public";
import type { PreparedPressureGeometryPort } from "../../domain/geometry/pressure/prepared-pressure-geometry";

import type { TextPaintGeometry } from "../../domain/geometry/text-paint-geometry";

export type SelectionMode = "add" | "preserve-or-replace" | "replace";

/** Undefined denotes a heavy geometry/index batch; numbers charge bounded sample/predicate work. */
export type SelectionQueryStep = number | void;

export function selectElement(
  selection: ReadonlySet<string>,
  elementId: string,
  mode: SelectionMode,
): ReadonlySet<string> {
  if (mode === "preserve-or-replace" && selection.has(elementId)) {
    return selection;
  }
  if (mode === "replace") {
    return singleton(elementId);
  }
  const next = new Set(selection);
  next.add(elementId);
  return sameSelection(selection, next) ? selection : next;
}

export interface SelectionAreaCandidate {
  readonly id: string;
  readonly bounds: Bounds;
  readonly element: InkElementV1;
  readonly preparedPressure?: PreparedPressureGeometryPort;
  readonly textPaintGeometry?: TextPaintGeometry;
}

/** A false candidate-stream result discards an invalidated spatial query atomically. */
export function* selectBySelectionAreaCandidatesSteps(
  selection: ReadonlySet<string>,
  area: SelectionArea,
  inclusion: SelectionAreaInclusion,
  additive: boolean,
  candidates: Generator<SelectionAreaCandidate | undefined, boolean>,
): Generator<SelectionQueryStep, ReadonlySet<string>> {
  const next = additive ? new Set(selection) : new Set<string>();
  try {
    let step = candidates.next();
    while (!step.done) {
      if (step.value !== undefined && step.value.element.locked !== true) {
        const { id, bounds, element, preparedPressure, textPaintGeometry } = step.value;
        if (
          yield* elementMatchesSelectionAreaSteps(
            area,
            element,
            inclusion,
            bounds,
            preparedPressure,
            textPaintGeometry,
          )
        ) {
          next.add(id);
        }
      }
      // Indexed lasso visits are charged by the geometry generator above.
      yield step.value === undefined ? undefined : 1;
      step = candidates.next();
    }
    return !step.value || sameSelection(selection, next) ? selection : next;
  } finally {
    candidates.return(false);
  }
}

function singleton(id: string): ReadonlySet<string> {
  return new Set([id]);
}

export function sameSelection(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false;
    }
  }
  return true;
}

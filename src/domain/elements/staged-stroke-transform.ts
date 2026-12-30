import type { InkElementV1, StrokeElementV1 } from "../schema/types";
import {
  assertGeometryNumber,
  assertRotation,
  createStatistics,
  toValidationError,
} from "../schema/validation-internals";
import { isStoredStrokeTransform, storedStrokeOffsetWithinRange } from "./stroke-replacement-proof";
import { FILE_SCHEMA_LIMITS } from "../schema/constants";
import { assertStrokeSamplesSteps } from "../schema/stroke-sample-validation";
import { stageStrokeSamplesSteps } from "./runtime-element-copy";

/** Reuse only immutable non-geometry fields. Never adopt a draft's mutable samples. */
export function stageStrokeTransform(
  current: InkElementV1,
  draft: InkElementV1,
): Generator<void | boolean, StrokeElementV1> | undefined {
  if (
    current.kind !== "stroke" ||
    draft.kind !== "stroke" ||
    !isStoredStrokeTransform(current, draft)
  ) {
    return undefined;
  }
  const samples = stageStrokeSamplesSteps(draft.points, current.points);
  return stageGeometry(current, draft, samples);
}

function* stageGeometry(
  current: StrokeElementV1,
  draft: StrokeElementV1,
  samples: Generator<void, StrokeElementV1["points"]>,
): Generator<void | boolean, StrokeElementV1> {
  const points = yield* samples;
  yield;
  const maximum = FILE_SCHEMA_LIMITS.absoluteCoordinate;
  try {
    assertRotation(draft.rotation, "$.rotation");
    assertGeometryNumber(draft.pivot.x, "$.pivot.x", maximum);
    assertGeometryNumber(draft.pivot.y, "$.pivot.y", maximum);
    if (draft.offset !== undefined) {
      assertGeometryNumber(draft.offset.x, "$.offset.x", maximum);
      assertGeometryNumber(draft.offset.y, "$.offset.y", maximum);
    }
    if (points !== current.points) {
      yield* assertStrokeSamplesSteps(
        points,
        "$.points",
        {
          allowRuntimeStrokeBuffers: true,
          limits: FILE_SCHEMA_LIMITS,
          statistics: createStatistics(),
        },
        draft.offset,
        256,
      );
    }
  } catch (error: unknown) {
    throw Object.assign(
      new RangeError(`Invalid runtime element: ${toValidationError(error).code}`),
      {
        cause: error,
      },
    );
  }
  const staged = { ...draft, points };
  if (points === current.points && !storedStrokeOffsetWithinRange(staged)) {
    throw new RangeError("Invalid runtime element: invalid-range");
  }
  if (Array.isArray(points)) {
    Object.freeze(points);
  }
  return Object.freeze(staged);
}

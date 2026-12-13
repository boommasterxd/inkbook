import type { EndpointConnectionV1, ShapeAnchorV1 } from "./types";
import {
  type ValidationContext,
  assertExactKeys,
  assertIntegerRange,
  assertOneOf,
  assertRecord,
  assertUuid,
  fail,
} from "./validation-internals";
const BOX_ANCHORS = [
  "top-left",
  "top-center",
  "top-right",
  "middle-right",
  "bottom-right",
  "bottom-center",
  "bottom-left",
  "middle-left",
] as const;

export function assertConnection(
  value: unknown,
  path: string,
  context: ValidationContext,
): asserts value is EndpointConnectionV1 | null {
  if (value === null) {
    return;
  }
  assertRecord(value, path);
  assertExactKeys(value, ["targetId", "anchor"], path);
  assertUuid(value.targetId, `${path}.targetId`);
  assertShapeAnchor(value.anchor, `${path}.anchor`);
  context.statistics.connectedEndpoints += 1;
  if (context.statistics.connectedEndpoints > context.limits.connectedEndpoints) {
    fail("connection-limit-exceeded", path, "Connected endpoint count exceeds the limit.");
  }
}

function assertShapeAnchor(value: unknown, path: string): asserts value is ShapeAnchorV1 {
  assertRecord(value, path);
  switch (value.kind) {
    case "box":
      assertExactKeys(value, ["kind", "position"], path);
      assertOneOf(value.position, BOX_ANCHORS, `${path}.position`);
      return;
    case "ellipse-cardinal":
      assertExactKeys(value, ["kind", "angle"], path);
      assertOneOf(value.angle, [0, 90, 180, 270] as const, `${path}.angle`);
      return;
    case "polygon-vertex":
    case "polygon-edge-midpoint":
    case "coordinate-axis-end":
      assertExactKeys(value, ["kind", "index"], path);
      assertIntegerRange(value.index, 0, Number.MAX_SAFE_INTEGER, `${path}.index`);
      return;
    case "coordinate-origin":
      assertExactKeys(value, ["kind"], path);
      return;
    case "linear-endpoint":
      assertExactKeys(value, ["kind", "endpoint"], path);
      assertOneOf(value.endpoint, ["start", "end"] as const, `${path}.endpoint`);
      return;
    default:
      fail("invalid-anchor", `${path}.kind`, "Unsupported semantic anchor.");
  }
}

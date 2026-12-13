import type { BackgroundV1, PageV1 } from "./types";
import { PAGE_INNER_WIDTH, PAGE_MARGIN } from "./constants";
import {
  assertExactKeys,
  assertIntegerRange,
  assertLiteral,
  assertOneOf,
  assertRecord,
  fail,
} from "./validation-internals";
export function assertPage(value: unknown, path: string): asserts value is PageV1 {
  assertRecord(value, path);
  assertExactKeys(
    value,
    ["innerWidth", "margin", "background", "activeBufferLines", "lockedBufferLines"],
    path,
  );
  assertLiteral(value.innerWidth, PAGE_INNER_WIDTH, `${path}.innerWidth`);
  assertLiteral(value.margin, PAGE_MARGIN, `${path}.margin`);
  assertBackground(value.background, `${path}.background`);
  assertIntegerRange(value.activeBufferLines, 1, 8, `${path}.activeBufferLines`);
  assertIntegerRange(value.lockedBufferLines, 0, 8, `${path}.lockedBufferLines`);
}

function assertBackground(value: unknown, path: string): asserts value is BackgroundV1 {
  assertRecord(value, path);
  if (value.type === "none") {
    assertExactKeys(value, ["type"], path);
    return;
  }
  assertExactKeys(value, ["type", "spacing"], path);
  if (value.type === "lines" || value.type === "dots" || value.type === "squares") {
    assertOneOf(value.spacing, [25, 33.333333333333336, 50, 100] as const, `${path}.spacing`);
    return;
  }
  fail("invalid-literal", `${path}.type`, "Unsupported background type.");
}

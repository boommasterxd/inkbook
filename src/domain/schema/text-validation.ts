import {
  MAX_TEXT_SOURCE_LENGTH,
  MAX_TEXT_STYLE_RANGES,
  assertTextArray,
  assertTextSourceRange,
  assertTextString,
  assertTextStyle,
} from "./text-validation-primitives";
import {
  type UnknownRecord,
  type ValidationContext,
  assertBoxGeometry,
  assertExactKeys,
  assertIntegerRange,
  assertOneOf,
  assertRecord,
  assertUnitInterval,
  fail,
} from "./validation-internals";
import { measuredTextPayloadBytes, textBackgroundPayloadBytes } from "./text-payload-size";
import { MAX_DOCUMENT_TEXT_BYTES } from "./constants";
import type { PointV1 } from "./types";
import { assertColor } from "./style-validation";
import { assertTextLayoutSteps } from "./text-layout-validation";
import { canonicalizeGeometryNumber } from "./canonical";

export function* assertTextElementSteps(
  value: UnknownRecord & { pivot: PointV1; id: string },
  path: string,
  context: ValidationContext,
): Generator<void, void> {
  assertExactKeys(
    value,
    [
      "kind",
      "id",
      "createdAt",
      "rotation",
      "pivot",
      ...(value.locked === undefined ? [] : ["locked"]),
      "x",
      "y",
      "width",
      "height",
      "source",
      "style",
      "ranges",
      "paragraphs",
      "backgroundColor",
      "backgroundOpacity",
      "layout",
    ],
    path,
  );
  assertBoxGeometry(value, path, context.limits.absoluteCoordinate);
  if (value.width < 0 || value.height < 0) {
    fail("invalid-range", path, "Text dimensions must be nonnegative.");
  }
  const { pivot } = value;
  if (
    pivot.x !== canonicalizeGeometryNumber(value.x + value.width / 2) ||
    pivot.y !== canonicalizeGeometryNumber(value.y + value.height / 2)
  ) {
    fail("invalid-range", `${path}.pivot`, "Text pivot must equal its bounds center.");
  }
  assertTextString(value.source, MAX_TEXT_SOURCE_LENGTH, `${path}.source`);
  assertTextStyle(value.style, `${path}.style`);
  if (value.backgroundColor !== null) {
    assertColor(value.backgroundColor, `${path}.backgroundColor`);
  }
  assertUnitInterval(value.backgroundOpacity, `${path}.backgroundOpacity`);
  const { rangeCount, backgroundBytes } = yield* assertRanges(
    value.ranges,
    value.source.length,
    `${path}.ranges`,
  );
  const paragraphCount = yield* assertParagraphs(
    value.paragraphs,
    value.source,
    `${path}.paragraphs`,
  );
  const { bytes: layoutBytes, padding } = yield* assertTextLayoutSteps(
    value.layout,
    value.source.length,
    path,
    context,
  );
  if (padding > value.width / 4 || padding * 2 > value.height) {
    fail(
      "invalid-range",
      `${path}.layout.padding`,
      "Text padding must fit inside the outer field.",
    );
  }
  context.textPayloadBytes =
    (context.textPayloadBytes ?? 0) +
    measuredTextPayloadBytes({
      id: value.id,
      style: value.style,
      source: value.source,
      rangeCount,
      paragraphCount,
      backgroundBytes,
      layoutBytes,
    });
  if (context.textPayloadBytes > MAX_DOCUMENT_TEXT_BYTES) {
    fail("invalid-range", path, "Aggregate text payload exceeds the document memory limit.");
  }
}

function* assertRanges(
  value: unknown,
  length: number,
  path: string,
): Generator<void, { rangeCount: number; backgroundBytes: number }> {
  let backgroundBytes = 0;
  assertTextArray(value, MAX_TEXT_STYLE_RANGES, path);
  for (let index = 0; index < value.length; index += 1) {
    const range: unknown = value[index];
    const location = `${path}[${index}]`;
    assertRecord(range, location);
    assertExactKeys(range, ["start", "end", "style"], location);
    assertTextSourceRange(range, length, location);
    if (range.start === range.end) {
      fail("invalid-range", location, "Formatting ranges must be nonempty.");
    }
    assertTextStyle(range.style, `${location}.style`, true);
    backgroundBytes += textBackgroundPayloadBytes(range.style);
    yield;
  }
  return { rangeCount: value.length, backgroundBytes };
}

function* assertParagraphs(value: unknown, source: string, path: string): Generator<void, number> {
  assertTextArray(value, MAX_TEXT_STYLE_RANGES, path);
  let previous = -1;
  for (let index = 0; index < value.length; index += 1) {
    const paragraph: unknown = value[index];
    const location = `${path}[${index}]`;
    assertRecord(paragraph, location);
    assertExactKeys(paragraph, ["start", "alignment"], location);
    assertIntegerRange(paragraph.start, 0, source.length, `${location}.start`);
    if (
      paragraph.start <= previous ||
      (paragraph.start > 0 && source[paragraph.start - 1] !== "\n")
    ) {
      fail("invalid-range", location, "Paragraph offsets must be ordered paragraph starts.");
    }
    assertOneOf(
      paragraph.alignment,
      ["left", "center", "right", "justify"] as const,
      `${location}.alignment`,
    );
    previous = paragraph.start;
    yield;
  }
  return value.length;
}

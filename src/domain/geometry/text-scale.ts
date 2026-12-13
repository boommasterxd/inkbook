import type {
  TextElementV2,
  TextLayoutLineV2,
  TextLayoutRunV2,
  TextLayoutV2,
  TextMathLayoutV2,
  TextRangeStyleV2,
  TextStyleRangeV2,
  TextTableLayoutV2,
} from "../schema/types";
import { canonicalizeGeometryNumber } from "../schema/canonical";
import { scaleMathPathDataSteps } from "./text-math-path";

export function scaledTextContent(
  element: TextElementV2,
  factor: number,
  outerWidth?: number,
): TextElementV2 {
  const steps = scaledTextContentSteps(element, factor, "scale", outerWidth);
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

/** Yields bounded operations under the owning scheduler. Reflow drafts retain only
 * source styles, font binding and proportional padding for the native layout producer.
 */
export function* scaledTextContentSteps(
  element: TextElementV2,
  factor: number,
  layoutMode: "scale" | "reflow" = "scale",
  outerWidth = canonicalizeGeometryNumber(element.width * factor),
): Generator<void, TextElementV2> {
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new RangeError("Text scale must be positive and finite.");
  }
  const number = (value: number) => canonicalizeGeometryNumber(value * factor);
  const style = (value: TextRangeStyleV2): TextRangeStyleV2 =>
    value.fontSize === undefined ? { ...value } : { ...value, fontSize: number(value.fontSize) };
  const lines: TextLayoutLineV2[] = [];
  const layout: TextLayoutV2 = {
    version: 1,
    lines,
    ...(element.layout.padding === undefined
      ? {}
      : {
          padding: Math.min(number(element.layout.padding), Math.floor(outerWidth * 250) / 1000),
        }),
    ...(element.layout.baseFontResourceId === undefined
      ? {}
      : { baseFontResourceId: element.layout.baseFontResourceId }),
  };
  for (const line of layoutMode === "scale" ? element.layout.lines : []) {
    const runs: TextLayoutRunV2[] = [];
    for (const run of line.runs) {
      runs.push({
        ...run,
        x: number(run.x),
        width: number(run.width),
        ...scaledRunInkBounds(run, factor),
        ...(run.style === undefined ? {} : { style: style(run.style) }),
      });
      yield;
    }
    lines.push({
      x: number(line.x),
      y: number(line.y),
      width: number(line.width),
      height: number(line.height),
      baseline: number(line.baseline),
      runs,
    });
    yield;
  }
  if (layoutMode === "scale" && element.layout.math !== undefined) {
    const mathLayouts: TextMathLayoutV2[] = [];
    for (const math of element.layout.math) {
      const paths: TextMathLayoutV2["paths"][number][] = [];
      for (const path of math.paths) {
        paths.push({ ...path, d: yield* scaleMathPathDataSteps(path.d, factor) });
      }
      mathLayouts.push({
        ...math,
        x: number(math.x),
        y: number(math.y),
        width: number(math.width),
        height: number(math.height),
        paths,
      });
      yield;
    }
    layout.math = mathLayouts;
  }
  if (layoutMode === "scale" && element.layout.tables !== undefined) {
    layout.tables = yield* scaledTextTablesSteps(element.layout.tables, number);
  }
  const ranges: TextStyleRangeV2[] = [];
  for (const range of element.ranges) {
    ranges.push({ ...range, style: style(range.style) });
    yield;
  }
  return {
    ...element,
    style: { ...element.style, fontSize: number(element.style.fontSize) },
    ranges,
    layout,
  };
}

function* scaledTextTablesSteps(
  input: readonly TextTableLayoutV2[],
  scale: (value: number) => number,
): Generator<void, TextTableLayoutV2[]> {
  const tables: TextTableLayoutV2[] = [];
  for (const table of input) {
    const rowHeights: number[] = [];
    for (const height of table.rowHeights) {
      rowHeights.push(scale(height));
      yield;
    }
    tables.push({
      ...table,
      x: scale(table.x),
      y: scale(table.y),
      width: scale(table.width),
      height: canonicalizeGeometryNumber(rowHeights.reduce((sum, height) => sum + height, 0)),
      borderWidth: scale(table.borderWidth),
      rowHeights,
    });
    yield;
  }
  return tables;
}

function scaledRunInkBounds(
  run: TextLayoutRunV2,
  factor: number,
): Pick<TextLayoutRunV2, "inkBounds"> {
  const bounds = run.inkBounds;
  if (bounds === undefined) {
    return {};
  }
  const outward = (value: number, round: (value: number) => number) =>
    canonicalizeGeometryNumber(round(value * factor * 1000) / 1000);
  return {
    inkBounds: {
      minX: outward(bounds.minX, Math.floor),
      minY: outward(bounds.minY, Math.floor),
      maxX: outward(bounds.maxX, Math.ceil),
      maxY: outward(bounds.maxY, Math.ceil),
    },
  };
}

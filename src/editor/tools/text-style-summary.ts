import type { ColorV1, TextElementV2, TextStyleV2 } from "../../domain/schema/public";
import { textStyleAt, textStyleSegmentsSteps } from "../../domain/text/text-style-segments";
import type { MixedValue } from "../selection/structural-style";
import { effectiveTextBackground } from "../../domain/geometry/text-backgrounds";

export interface TextSelectionStyleSummary {
  readonly kind: "text";
  readonly style: { readonly [Key in keyof TextStyleV2]: MixedValue<TextStyleV2[Key]> };
  readonly alignment: MixedValue<TextElementV2["paragraphs"][number]["alignment"]>;
  readonly backgroundColor: MixedValue<ColorV1 | null>;
  readonly backgroundOpacity: MixedValue<number>;
}

export function summarizeTextStyle(elements: readonly TextElementV2[]): TextSelectionStyleSummary {
  const backgrounds: TextBackgroundValue[] = [];
  const effective = elements.flatMap((element) => effectiveTextStyles(element, backgrounds));
  const commonStyle = <Key extends keyof TextStyleV2>(key: Key): MixedValue<TextStyleV2[Key]> =>
    commonTextValue(effective.map((style) => style[key]));
  return {
    kind: "text",
    style: {
      fontFamily: commonStyle("fontFamily"),
      fontSize: commonStyle("fontSize"),
      color: commonStyle("color"),
      opacity: commonStyle("opacity"),
      bold: commonStyle("bold"),
      italic: commonStyle("italic"),
      underline: commonStyle("underline"),
      strikethrough: commonStyle("strikethrough"),
    },
    alignment: commonTextValue(
      elements.flatMap((element) =>
        element.paragraphs.length === 0
          ? ["left" as const]
          : element.paragraphs.map(({ alignment }) => alignment),
      ),
    ),
    backgroundColor: commonTextValue(backgrounds.map(({ color }) => color)),
    backgroundOpacity: commonTextValue(backgrounds.map(({ opacity }) => opacity)),
  };
}

export function commonTextValue<T>(values: readonly T[]): MixedValue<T> {
  const first = values[0]!;
  return values.every((value) => equalTextValue(value, first)) ? first : "mixed";
}

export function equalTextValue(left: unknown, right: unknown): boolean {
  if (
    typeof left === "object" &&
    left !== null &&
    "type" in left &&
    typeof right === "object" &&
    right !== null &&
    "type" in right
  ) {
    return (
      left.type === right.type &&
      ("value" in left ? left.value : undefined) === ("value" in right ? right.value : undefined)
    );
  }
  return Object.is(left, right);
}

export type TextBackgroundValue = ReturnType<typeof effectiveTextBackground>;

export function effectiveTextStyles(
  element: TextElementV2,
  backgrounds?: TextBackgroundValue[],
): readonly TextStyleV2[] {
  backgrounds?.push(effectiveTextBackground(element, {}));
  const sizes = baseFontSizeSegments(element);
  const styles: TextStyleV2[] = [];
  for (const line of element.layout.lines) {
    for (const run of line.runs) {
      if (!run.text.length) {
        continue;
      }
      backgrounds?.push(effectiveTextBackground(element, run.style ?? {}));
      styles.push({
        ...element.style,
        ...run.style,
        fontSize: sizes.length
          ? (textStyleAt(sizes, run.start).fontSize ?? element.style.fontSize)
          : element.style.fontSize,
      });
    }
  }
  if (backgrounds && element.layout.math?.length) {
    const steps = textStyleSegmentsSteps(element.ranges, element.source.length);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    for (const math of element.layout.math) {
      backgrounds.push(effectiveTextBackground(element, textStyleAt(step.value, math.start)));
    }
  }
  return styles.length ? styles : [element.style];
}

/** The font-size control edits the pre-heading size, while other controls reflect rendered glyphs. */
function baseFontSizeSegments(element: TextElementV2) {
  if (!element.ranges.some(({ style }) => style.fontSize !== undefined)) {
    return [];
  }
  const steps = textStyleSegmentsSteps(element.ranges, element.source.length);
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

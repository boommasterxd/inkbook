import type {
  ArrowNodeV1,
  ColorV1,
  ImageElementV3,
  InkElementV1,
  OutlineStyleV1,
  ShapeStyleV1,
  StrokeStyleV1,
} from "../../domain/schema/public";
type StyledElement = Exclude<InkElementV1, ImageElementV3>;

export type { TextSelectionStyleSummary } from "./text-style-summary";
import {
  type MixedValue,
  type StructuralStyleSummary,
  summarizeStructuralStyle,
} from "../selection/structural-style";
import type { StartupToolV1, ToolDefaultsV1 } from "../../domain/settings/types";
import {
  type TextBackgroundValue,
  type TextSelectionStyleSummary,
  commonTextValue,
  effectiveTextStyles,
  summarizeTextStyle,
} from "./text-style-summary";

export interface StrokeSelectionStyleSummary {
  readonly kind: "stroke";
  readonly color: MixedValue<ColorV1>;
  readonly width: MixedValue<StrokeStyleV1["width"]>;
  readonly opacity: MixedValue<number>;
  readonly pressureEnabled: MixedValue<boolean> | null;
}

export interface OutlineSelectionStyleSummary {
  readonly kind: "outline";
  readonly outlineColor: MixedValue<ColorV1>;
  readonly outlineWidth: MixedValue<OutlineStyleV1["outlineWidth"]>;
  readonly outlineStyle: MixedValue<OutlineStyleV1["outlineStyle"]>;
  readonly outlineOpacity: MixedValue<number>;
  readonly fill: {
    readonly color: MixedValue<ShapeStyleV1["fillColor"]>;
    readonly opacity: MixedValue<number>;
  } | null;
  readonly arrowNodes: {
    readonly start: MixedValue<ArrowNodeV1>;
    readonly end: MixedValue<ArrowNodeV1>;
  } | null;
  readonly structural: StructuralStyleSummary;
}

export type SelectionStyleSummary =
  | TextSelectionStyleSummary
  | StrokeSelectionStyleSummary
  | OutlineSelectionStyleSummary
  | (Pick<StrokeSelectionStyleSummary, "color" | "opacity"> & {
      readonly kind: "common";
      readonly width: MixedValue<OutlineStyleV1["outlineWidth"]> | null;
      readonly fill?: {
        readonly color: MixedValue<ShapeStyleV1["fillColor"]>;
        readonly opacity: MixedValue<number>;
      } | null;
    })
  | null;

export type ActiveToolStyleSummary =
  | { readonly kind: "text"; readonly values: ToolDefaultsV1["text"] }
  | { readonly kind: "select"; readonly values: ToolDefaultsV1["select"] }
  | { readonly kind: "eraser"; readonly radius: number }
  | {
      readonly kind: "stroke";
      readonly color: ColorV1;
      readonly width: StrokeStyleV1["width"];
      readonly opacity: number;
      readonly pressureEnabled: boolean | null;
      readonly holdToShapeEnabled: boolean | null;
    }
  | {
      readonly kind: "outline";
      readonly style: OutlineStyleV1;
      readonly snappingEnabled: boolean | null;
      readonly fill: Pick<ShapeStyleV1, "fillColor" | "fillOpacity"> | null;
      readonly arrowNodes: { readonly start: ArrowNodeV1; readonly end: ArrowNodeV1 } | null;
      readonly structural:
        | { readonly kind: "coordinate-system"; readonly dimension: "2d" | "3d" }
        | { readonly kind: "table"; readonly columns: number }
        | null;
    }
  | null;

export function summarizeSelectionStyle(input: readonly InkElementV1[]): SelectionStyleSummary {
  const elements = input.filter((element) => element.kind !== "image");
  if (elements.length === 0) {
    return null;
  }
  if (elements.every((element) => element.kind === "text")) {
    return summarizeTextStyle(elements);
  }
  if (elements.every(isStrokeStyled)) {
    return summarizeStrokeSelection(elements);
  }
  if (!elements.every(isOutlineStyled)) {
    return summarizeCommonSelection(elements);
  }

  const styles = elements.map(({ style }) => style);
  const closedStyles = elements.every(isClosedShape) ? elements.map(({ style }) => style) : null;
  const arrows = elements.every((element) => element.kind === "arrow") ? elements : null;
  return {
    kind: "outline",
    outlineColor: common(
      styles.map(({ outlineColor }) => outlineColor),
      equalColor,
    ),
    outlineWidth: common(styles.map(({ outlineWidth }) => outlineWidth)),
    outlineStyle: common(styles.map(({ outlineStyle }) => outlineStyle)),
    outlineOpacity: common(styles.map(({ outlineOpacity }) => outlineOpacity)),
    fill:
      closedStyles === null
        ? null
        : {
            color: common(
              closedStyles.map(({ fillColor }) => fillColor),
              equalNullableColor,
            ),
            opacity: common(closedStyles.map(({ fillOpacity }) => fillOpacity)),
          },
    arrowNodes:
      arrows === null
        ? null
        : {
            start: common(arrows.map(({ startNode }) => startNode)),
            end: common(arrows.map(({ endNode }) => endNode)),
          },
    structural: summarizeStructuralStyle(elements),
  };
}

export function summarizeActiveToolStyle(
  toolValues: ToolDefaultsV1,
  tool: StartupToolV1,
): ActiveToolStyleSummary {
  if (tool === "text") {
    return { kind: "text", values: structuredClone(toolValues.text) };
  }
  if (tool === "select") {
    return { kind: "select", values: structuredClone(toolValues.select) };
  }
  if (tool === "eraser") {
    return { kind: "eraser", radius: toolValues.eraser.radius };
  }
  if (tool === "draw") {
    return { kind: "stroke", ...structuredClone(toolValues.pen) };
  }
  if (tool === "highlighter" || tool === "straight-highlighter") {
    const values = tool === "highlighter" ? toolValues.highlighter : toolValues.straightHighlighter;
    return {
      kind: "stroke",
      ...structuredClone(values),
      pressureEnabled: null,
      holdToShapeEnabled: null,
    };
  }

  const style = structuredClone(toolValues.shapes[tool]);
  const fill = isShapeStyle(style)
    ? { fillColor: style.fillColor, fillOpacity: style.fillOpacity }
    : null;
  const arrowNodes =
    tool === "arrow" ? { start: toolValues.arrow.startNode, end: toolValues.arrow.endNode } : null;
  let structural;
  if (tool === "coordinate-system") {
    structural = { kind: tool, dimension: toolValues.coordinateSystem.dimension };
  } else {
    if (tool === "table") {
      structural = { kind: tool, columns: toolValues.table.columns };
    } else {
      structural = null;
    }
  }
  const snappingEnabled =
    tool === "line" || tool === "arrow" ? toolValues[tool].snappingEnabled : null;
  return {
    kind: "outline",
    style: outlinePart(style),
    snappingEnabled,
    fill,
    arrowNodes,
    structural,
  };
}

function summarizeCommonSelection(elements: readonly StyledElement[]): SelectionStyleSummary {
  const backgrounds: TextBackgroundValue[] = [];
  const styles = elements.flatMap<{ readonly color: ColorV1; readonly opacity: number }>(
    (element) => {
      if (element.kind === "text") {
        return effectiveTextStyles(element, backgrounds);
      }
      if (isStrokeStyled(element)) {
        return [element.style];
      }
      if (isClosedShape(element)) {
        backgrounds.push({ color: element.style.fillColor, opacity: element.style.fillOpacity });
      }
      return [{ color: element.style.outlineColor, opacity: element.style.outlineOpacity }];
    },
  );
  const hasText = elements.some((element) => element.kind === "text");
  const fill =
    hasText && elements.every((element) => element.kind === "text" || isClosedShape(element))
      ? {
          color: commonTextValue(backgrounds.map(({ color }) => color)),
          opacity: commonTextValue(backgrounds.map(({ opacity }) => opacity)),
        }
      : null;
  return {
    kind: "common",
    color: commonTextValue(styles.map(({ color }) => color)),
    opacity: common(styles.map(({ opacity }) => opacity)),
    width: hasText
      ? null
      : common(
          elements.flatMap((element) => {
            if (element.kind === "text") {
              return [];
            }
            return [isStrokeStyled(element) ? element.style.width : element.style.outlineWidth];
          }),
        ),
    ...(hasText ? { fill } : {}),
  };
}

function summarizeStrokeSelection(
  elements: readonly (InkElementV1 & { readonly style: StrokeStyleV1 })[],
): StrokeSelectionStyleSummary {
  const styles = elements.map(({ style }) => style);
  const pens = elements.every((element) => element.kind === "stroke" && element.tool === "pen");
  return {
    kind: "stroke",
    ...summarizePaint(styles),
    pressureEnabled: pens ? common(styles.map(({ pressureEnabled }) => pressureEnabled)) : null,
  };
}

function summarizePaint<Width extends OutlineStyleV1["outlineWidth"]>(
  styles: readonly { readonly color: ColorV1; readonly width: Width; readonly opacity: number }[],
) {
  return {
    color: common(
      styles.map(({ color }) => color),
      equalColor,
    ),
    width: common(styles.map(({ width }) => width)),
    opacity: common(styles.map(({ opacity }) => opacity)),
  };
}

function common<T>(
  values: readonly T[],
  equals: (left: T, right: T) => boolean = Object.is,
): MixedValue<T> {
  const first = values[0]!;
  return values.every((value) => equals(value, first)) ? first : "mixed";
}

function equalColor(left: ColorV1, right: ColorV1): boolean {
  return (
    left.type === right.type &&
    (left.type === "theme-text" || (right.type === "rgba" && left.value === right.value))
  );
}

function equalNullableColor(left: ColorV1 | null, right: ColorV1 | null): boolean {
  return left === null || right === null ? left === right : equalColor(left, right);
}

function isStrokeStyled(
  element: StyledElement,
): element is StyledElement & { readonly style: StrokeStyleV1 } {
  return element.kind === "stroke" || element.kind === "straight-highlighter";
}

function isOutlineStyled(
  element: StyledElement,
): element is StyledElement & { readonly style: OutlineStyleV1 } {
  return !isStrokeStyled(element) && element.kind !== "text";
}

function isClosedShape(
  element: StyledElement,
): element is StyledElement & { readonly style: ShapeStyleV1 } {
  return (
    element.kind === "rectangle" ||
    element.kind === "ellipse" ||
    element.kind === "triangle" ||
    element.kind === "octagon" ||
    element.kind === "star" ||
    element.kind === "parallelogram" ||
    element.kind === "diamond"
  );
}

function isShapeStyle(style: OutlineStyleV1 | ShapeStyleV1): style is ShapeStyleV1 {
  return "fillColor" in style;
}

function outlinePart(style: OutlineStyleV1 | ShapeStyleV1): OutlineStyleV1 {
  return {
    outlineColor: style.outlineColor,
    outlineWidth: style.outlineWidth,
    outlineStyle: style.outlineStyle,
    outlineOpacity: style.outlineOpacity,
  };
}

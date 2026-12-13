import type {
  ArrowElementV1,
  BoxShapeElementV1,
  InkElementV1,
  LineElementV1,
  StrokeElementV1,
} from "../../../domain/schema/types";
import { type SourceRecord, array, invalid, record, text } from "./source-values";
import {
  canonicalizeGeometryNumber,
  canonicalizeRotation,
  canonicalizeUnitIntervalNumber,
} from "../../../domain/schema/canonical";
import type { ObsidianInkWarningCode } from "./warnings";
import { canonicalElement } from "../../serialization/metadata/canonical-snapshot";
import { captureRuntimeElementHeader } from "../../../domain/elements/runtime-element-copy";
import { createClosedShapeGeometry } from "../../../domain/geometry/creation";

export type ImportedStroke = Omit<StrokeElementV1, "points"> & { points: number[] };
export type ImportedShape = ArrowElementV1 | BoxShapeElementV1 | LineElementV1;
export type ImportedElement = ImportedStroke | ImportedShape;

/** The native writer owns field selection; conversion adds only the required precision rounding. */
export function* canonicalTargetSteps(
  element: ImportedElement,
  warnings: Set<ObsidianInkWarningCode>,
): Generator<void, InkElementV1> {
  if (element.kind !== "stroke") {
    const target = captureRuntimeElementHeader(element);
    roundHeader(target, warnings);
    if (target.kind !== "line" && target.kind !== "arrow") {
      const geometry = createClosedShapeGeometry(
        { x: target.x, y: target.y },
        { x: target.x + target.width, y: target.y + target.height },
      );
      return canonicalElement({ ...target, pivot: geometry.pivot });
    }
    return canonicalElement(target);
  }
  const { points } = element;
  const header = captureRuntimeElementHeader(element);
  roundHeader(header, warnings);
  for (let index = 0; index < points.length; index += 3) {
    points[index] = rounded(points[index]!, false, warnings);
    points[index + 1] = rounded(points[index + 1]!, false, warnings);
    points[index + 2] = rounded(points[index + 2]!, true, warnings);
    yield;
  }
  const canonical = canonicalElement({ ...header, points: [] });
  if (canonical.kind !== "stroke") {
    invalid("Imported stroke lost its kind during canonicalization.");
  }
  return {
    ...canonical,
    points,
  };
}

function roundHeader(header: object, warnings: Set<ObsidianInkWarningCode>): void {
  for (const [name, entry] of Object.entries(header)) {
    const value: unknown = entry;
    if (typeof value === "number" && name !== "createdAt") {
      const number =
        name === "rotation"
          ? canonicalizeRotation(value)
          : rounded(value, name.toLowerCase().endsWith("opacity"), warnings);
      Reflect.set(header, name, number);
    } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      roundHeader(value, warnings);
    }
  }
}

function rounded(value: number, unit: boolean, warnings: Set<ObsidianInkWarningCode>): number {
  const result = unit ? canonicalizeUnitIntervalNumber(value) : canonicalizeGeometryNumber(value);
  if (result !== value) {
    warnings.add("nativePrecision");
  }
  return result;
}

export function* canvasOrderSteps(source: SourceRecord): Generator<void, SourceRecord[]> {
  const records: SourceRecord[] = [];
  const byId = new Map<string, SourceRecord>();
  for (const list of [
    array(source.strokes, "Canvas strokes"),
    array(source.shapes ?? [], "Canvas shapes"),
  ]) {
    for (const value of list) {
      const element = record(value, "Canvas element");
      const id = text(element.id, "Element id");
      if (byId.has(id)) {
        invalid("Duplicate source element id.");
      }
      byId.set(id, element);
      records.push(element);
      yield;
    }
  }
  if (source.elementOrder === undefined) {
    return records;
  }
  const order = array(source.elementOrder, "Element order");
  if (order.length !== records.length) {
    invalid("Incomplete source element order.");
  }
  const result: SourceRecord[] = [];
  for (const value of order) {
    const id = text(value, "Ordered element id");
    const element = byId.get(id);
    if (element === undefined) {
      invalid("Unknown or duplicate ordered element id.");
    }
    byId.delete(id);
    result.push(element);
    yield;
  }
  return result;
}

export function* sortSourceRecordsSteps(records: SourceRecord[]): Generator<void, SourceRecord[]> {
  let input = records;
  for (let width = 1; width < records.length; width *= 2) {
    const output: SourceRecord[] = [];
    for (let start = 0; start < records.length; start += width * 2) {
      let left = start;
      let right = Math.min(start + width, records.length);
      const middle = right;
      const end = Math.min(start + width * 2, records.length);
      while (left < middle || right < end) {
        const takeLeft =
          right >= end ||
          (left < middle && String(input[left]!.index) <= String(input[right]!.index));
        output.push(input[takeLeft ? left++ : right++]!);
        yield;
      }
    }
    input = output;
  }
  return input;
}

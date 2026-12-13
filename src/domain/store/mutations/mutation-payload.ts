import type { ElementMutation, ImmutableInkElement } from "../types";
import type { InkElementV1 } from "../../schema/public";

import { textElementPayloadBytes } from "../../schema/text-payload-size";

export function mutationStructurePayloadBytes(mutation: ElementMutation): number {
  let bytes =
    (mutation.bands.image.length +
      mutation.bands.content.length +
      mutation.bands.highlight.length) *
    80;
  for (const id of mutation.removeIds ?? []) {
    bytes += id.length * 2;
  }
  return bytes;
}

export function elementMutationPayloadBytes(element: InkElementV1 | ImmutableInkElement): number {
  const structuralBytes = 256 + element.id.length * 2;
  if (element.kind === "image") {
    return structuralBytes + element.assetId.length * 2 + 32;
  }
  if (element.kind === "text") {
    return textElementPayloadBytes(element);
  }
  if (element.kind === "stroke") {
    return structuralBytes + element.points.length * 8;
  }
  if (element.kind === "coordinate-system") {
    return structuralBytes + element.axes.length * 16;
  }
  if (element.kind === "table") {
    return structuralBytes + (element.columnOffsets?.length ?? 0) * 8;
  }
  return structuralBytes;
}

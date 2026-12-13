import { type InkElementV1, validateInkElementV1 } from "../../schema/public";
import type { ImmutableInkElement } from "../types";
import { isElementLockReplacement } from "./element-lock";
import { isValidatedInternalStyleReplacement } from "../../elements/stroke-replacement-proof";
import { renderBandOf } from "../../commands/render-bands";
import { validateRuntimeReplacement } from "../../elements/runtime-replacement-validation";

export function assertReplacementIdentity(
  current: ImmutableInkElement,
  replacement: InkElementV1,
): void {
  if (
    current.id !== replacement.id ||
    current.kind !== replacement.kind ||
    current.createdAt !== replacement.createdAt ||
    renderBandOf(current) !== renderBandOf(replacement)
  ) {
    throw new RangeError(
      "Replacement identity, kind, creation time, and render band are immutable.",
    );
  }
}

export function assertValidElement(element: InkElementV1): void {
  const result = validateInkElementV1(element);
  if (!result.ok) {
    throw new RangeError(`Invalid element replacement: ${result.error.code}`);
  }
}

export function assertValidReplacementElement(
  current: ImmutableInkElement,
  replacement: InkElementV1,
): void {
  if (isElementLockReplacement(current, replacement)) {
    return;
  }
  if (isValidatedInternalStyleReplacement(current, replacement)) {
    return;
  }
  const isOwnedRuntimeStroke =
    current.kind === "stroke" &&
    current.points instanceof Float64Array &&
    replacement.kind === "stroke" &&
    replacement.points instanceof Float64Array;
  const reusesStrokeSamples =
    current.kind === "stroke" &&
    replacement.kind === "stroke" &&
    current.points === replacement.points;
  const result =
    isOwnedRuntimeStroke || reusesStrokeSamples
      ? validateRuntimeReplacement(current, replacement)
      : validateInkElementV1(replacement);
  if (!result.ok) {
    throw new RangeError(`Invalid element replacement: ${result.error.code}`);
  }
}

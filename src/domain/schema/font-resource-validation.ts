import { assertExactKeys, assertIntegerRange, assertOneOf, fail } from "./validation-internals";
import { assertResourceDataSteps, resourceEntries } from "./resource-validation";
import {
  assertTextArray,
  assertTextFontFamily,
  assertTextString,
} from "./text-validation-primitives";
import type { FontResourceV2 } from "./types";

/** Container shape only; font decoders separately validate binary tables before loading. */
export function assertFontResourcesSteps(
  value: unknown,
  path: string,
): Generator<void, FontResourceV2[]>;
export function* assertFontResourcesSteps(
  value: unknown,
  path: string,
): Generator<void, unknown[]> {
  assertTextArray(value, 64, path);
  const ids = new Set<string>();
  let bytes = 0;
  for (const { resource, location } of resourceEntries(value, path)) {
    assertExactKeys(
      resource,
      [
        "id",
        "family",
        "weight",
        "style",
        "mimeType",
        "data",
        ...(resource.license === undefined ? [] : ["license"]),
        ...(resource.weightRange === undefined ? [] : ["weightRange"]),
      ],
      location,
    );
    assertTextString(resource.id, 128, `${location}.id`, false);
    if (!/^[a-zA-Z0-9_-]+$/.test(resource.id)) {
      fail("invalid-range", `${location}.id`, "Font identifiers must be ASCII identifiers.");
    }
    if (ids.has(resource.id)) {
      fail("duplicate-id", `${location}.id`, "Duplicate font resource identifier.");
    }
    ids.add(resource.id);
    assertTextFontFamily(resource.family, `${location}.family`);
    assertIntegerRange(resource.weight, 1, 1000, `${location}.weight`);
    if (resource.weightRange !== undefined) {
      assertTextArray(resource.weightRange, 2, `${location}.weightRange`);
      if (resource.weightRange.length !== 2) {
        fail("invalid-range", `${location}.weightRange`, "Font weight range requires two bounds.");
      }
      assertIntegerRange(resource.weightRange[0], 1, 1000, `${location}.weightRange[0]`);
      assertIntegerRange(
        resource.weightRange[1],
        resource.weightRange[0],
        1000,
        `${location}.weightRange[1]`,
      );
    }
    assertOneOf(resource.style, ["normal", "italic"] as const, `${location}.style`);
    assertOneOf(
      resource.mimeType,
      ["font/woff2", "font/woff", "font/ttf", "font/otf"] as const,
      `${location}.mimeType`,
    );
    if (typeof resource.data !== "string") {
      fail("invalid-range", `${location}.data`, "Font resources must use bounded Base64 data.");
    }
    yield* assertResourceDataSteps(resource.data, `${location}.data`, {
      maximumCharacters: 8 * 1024 * 1024,
      malformedMessage: "Font resources must use bounded Base64 data.",
      capacityMessage: "Font resources must use bounded Base64 data.",
    });
    bytes += resource.data.length;
    if (bytes > 32 * 1024 * 1024) {
      fail("invalid-range", path, "Font resources exceed the aggregate size limit.");
    }
    if (resource.license !== undefined) {
      assertTextString(resource.license, 16_384, `${location}.license`);
    }
  }
  return value;
}

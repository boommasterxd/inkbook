import type { SafeSvgPrelude } from "../../documents/safe-svg-validator";

/** Rehydrate descriptors only from the fully allowlisted sole raster payload. */
export function* restoreCompactImageResourcesSteps(
  value: unknown,
  prelude: SafeSvgPrelude | null,
): Generator<void, boolean> {
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    typeof value.version !== "number" ||
    ![3, 4, 5].includes(value.version) ||
    !("imageResources" in value)
  ) {
    return false;
  }
  if (!Array.isArray(value.imageResources)) {
    invalidImages();
  }
  const resources = prelude?.imageResources ?? [];
  for (let index = 0; index < value.imageResources.length; index++) {
    const resource: unknown = value.imageResources[index];
    if (!isCompactImageDescriptor(resource)) {
      invalidImages();
    }
    const payload = resources.find((image) => image.id === resource.id);
    if (
      payload === undefined ||
      payload.mimeType !== resource.mimeType ||
      payload.width !== resource.width ||
      payload.height !== resource.height
    ) {
      invalidImages();
    }
    value.imageResources[index] = payload;
    yield;
  }
  return value.imageResources.length > 0;
}

function isCompactImageDescriptor(
  value: unknown,
): value is Record<"id" | "mimeType" | "width" | "height", unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !Object.prototype.hasOwnProperty.call(value, "data") &&
    "id" in value &&
    "mimeType" in value &&
    "width" in value &&
    "height" in value &&
    Object.keys(value).length === 4
  );
}

function invalidImages(): never {
  throw new RangeError("Image descriptors do not match the embedded resources.");
}

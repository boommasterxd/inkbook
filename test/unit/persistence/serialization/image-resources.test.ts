import {
  decodeImageResourceSteps,
  validateImageResourceSteps,
} from "../../../../src/persistence/images/image-resources";
import { expect, it, vi } from "vitest";
import { exhaustValidation } from "../../../fixtures/persistence/safe-svg";
import { rasterResource } from "../../../fixtures/persistence/image-svg";

it("rejects forged raster identities, dimensions, MIME types and noncanonical payloads", () => {
  const resource = rasterResource();
  expect(exhaustValidation(validateImageResourceSteps(resource)).result).toBeUndefined();
  for (const forged of [
    { ...resource, id: "0".repeat(64) },
    { ...resource, width: 2 },
    { ...resource, mimeType: "image/jpeg" as const },
    { ...resource, data: resource.data + "=" },
    { ...resource, data: resource.data.replace("V", " ") },
    { ...resource, data: resource.data.replace("V", "_") },
  ]) {
    expect(() => exhaustValidation(validateImageResourceSteps(forged))).toThrow();
  }
});

it("decodes identical canonical bytes with the native and legacy image paths", () => {
  const resource = rasterResource();
  const decode = () => {
    const steps = decodeImageResourceSteps(resource);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    return step.value;
  };
  const expected = Array.from(atob(resource.data), (character) => character.charCodeAt(0));
  try {
    expect(Array.from(decode())).toEqual(expected);
    vi.stubGlobal(
      "Uint8Array",
      class extends Uint8Array {
        get setFromBase64(): undefined {
          return undefined;
        }
      },
    );
    expect(Array.from(decode())).toEqual(expected);
  } finally {
    vi.unstubAllGlobals();
  }
});

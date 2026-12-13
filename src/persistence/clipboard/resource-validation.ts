import type {
  FontResourceV2,
  ImageResourceV3,
  InkClipboardV1,
  InkElementV1,
} from "../../domain/schema/public";
import {
  assertImageBindingsSteps,
  assertImageResourcesSteps,
} from "../../domain/schema/image-validation";
import type { ClipboardResult } from "./types";
import { assertFontResourcesSteps } from "../../domain/schema/font-resource-validation";
import { usedFontResourcesSteps } from "../fonts/used-font-resources";
import { validateFontResourceSteps } from "../fonts/font-resources";
import { validateImageResourceSteps } from "../images/image-resources";

export interface ClipboardResourceSelection {
  readonly selectedFonts?: InkClipboardV1["fontResources"];
  readonly selectedImages?: InkClipboardV1["imageResources"];
}

type ClipboardResources = Pick<InkClipboardV1, "imageResources" | "fontResources">;
interface ClipboardResourceInput {
  readonly version: InkClipboardV1["version"];
  readonly imageResources: unknown;
  readonly fontResources: unknown;
}

const invalidResources = (message: string): ClipboardResult<never> => ({
  ok: false,
  error: { code: "invalid-schema", message },
});

export function* validateClipboardResourcesSteps(
  value: ClipboardResourceInput,
  elements: readonly InkElementV1[],
  runtime: ClipboardResourceSelection,
): Generator<boolean | void, ClipboardResult<ClipboardResources>> {
  try {
    const hasImages = elements.some((element) => element.kind === "image");
    if (value.version < 3 && (hasImages || value.imageResources !== undefined)) {
      return invalidResources("Images and image resources require clipboard version 3.");
    }
    let images = runtime.selectedImages;
    if (
      (hasImages || value.imageResources !== undefined) &&
      (value.imageResources === undefined || value.imageResources !== runtime.selectedImages)
    ) {
      images = yield* validateClipboardImagesSteps(value.imageResources, elements);
    }
    const hasText = elements.some((element) => element.kind === "text");
    if (value.version === 1 && (hasText || value.fontResources !== undefined)) {
      return invalidResources("Text and font resources require clipboard version 2.");
    }
    let fonts = runtime.selectedFonts;
    if (
      (hasText || value.fontResources !== undefined) &&
      (value.fontResources === undefined || value.fontResources !== runtime.selectedFonts)
    ) {
      fonts = yield* validateClipboardFontsSteps(value.fontResources, elements);
    }
    return {
      ok: true,
      value: {
        ...(value.imageResources === undefined || images === undefined
          ? {}
          : { imageResources: images }),
        ...(value.fontResources === undefined || fonts === undefined
          ? {}
          : { fontResources: fonts }),
      },
    };
  } catch {
    return invalidResources(
      "Clipboard resources are invalid or a required resource is unavailable.",
    );
  }
}

function* validateClipboardImagesSteps(
  input: unknown,
  elements: readonly InkElementV1[],
): Generator<boolean | void, ImageResourceV3[]> {
  const resources =
    input === undefined ? [] : yield* assertImageResourcesSteps(input, "$.imageResources");
  for (const resource of resources) {
    const verified = validateImageResourceSteps(resource);
    for (let step = verified.next(); !step.done; step = verified.next()) {
      yield true;
    }
  }
  yield* assertImageBindingsSteps(elements, resources);
  return resources;
}

function* validateClipboardFontsSteps(
  input: unknown,
  elements: readonly InkElementV1[],
): Generator<boolean | void, FontResourceV2[]> {
  let resources: FontResourceV2[] = [];
  if (input !== undefined) {
    const fonts = assertFontResourcesSteps(input, "$.fontResources");
    let step = fonts.next();
    for (; !step.done; step = fonts.next()) {
      yield true;
    }
    resources = step.value;
    for (const resource of resources) {
      const verified = validateFontResourceSteps(resource);
      for (let chunk = verified.next(); !chunk.done; chunk = verified.next()) {
        yield true;
      }
    }
  }
  yield* usedFontResourcesSteps(elements, resources);
  return resources;
}

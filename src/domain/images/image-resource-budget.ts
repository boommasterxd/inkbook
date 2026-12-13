import { IMAGE_LIMITS } from "./image-limits";
import type { ImageResourceV3 } from "../schema/types";

/** Accounts for each content-addressed image once without decoding or retaining its data. */
export class ImageResourceBudget {
  readonly #ids = new Set<string>();
  #bytes = 0;
  #pixels = 0;

  public tryInclude(resource: ImageResourceV3): boolean {
    if (this.#ids.has(resource.id)) {
      return true;
    }
    let padding;
    if (resource.data.endsWith("==")) {
      padding = 2;
    } else {
      if (resource.data.endsWith("=")) {
        padding = 1;
      } else {
        padding = 0;
      }
    }
    const bytes = this.#bytes + (resource.data.length / 4) * 3 - padding;
    const pixels = this.#pixels + resource.width * resource.height;
    if (
      bytes > IMAGE_LIMITS.documentBytes ||
      pixels > IMAGE_LIMITS.documentPixels ||
      this.#ids.size >= IMAGE_LIMITS.resources
    ) {
      return false;
    }
    this.#bytes = bytes;
    this.#pixels = pixels;
    this.#ids.add(resource.id);
    return true;
  }
}

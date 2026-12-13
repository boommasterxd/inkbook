import type { PendingPath, PreviewRequest } from "./progressive-preview-request";
import { ProgressivePreviewPath } from "../content/progressive-preview-path";

/** Advances canonical snapshot preparation while preserving connected request order. */
export class ProgressivePreviewCursor {
  public remainingConnected = 0;
  #position = 0;

  public retryPrevious(): void {
    this.#position -= 1;
  }

  public reset(): void {
    this.#position = 0;
    this.remainingConnected = 0;
  }

  public next(
    request: PreviewRequest,
    versions: Map<string, number>,
    deadline: number,
    now: () => number,
  ): PendingPath | false | undefined {
    if (request.connected && this.remainingConnected === 0) {
      return undefined;
    }
    for (let scanned = 0; scanned < request.ids.length; scanned += 1) {
      if (request.connected && this.remainingConnected <= 0) {
        return undefined;
      }
      const id = request.ids[this.#position % request.ids.length]!;
      this.#position += 1;
      if (request.connected) {
        this.remainingConnected -= 1;
      }
      if (versions.get(id) === request.version) {
        if (request.connected && now() >= deadline) {
          return false;
        }
        continue;
      }
      const element = request.materialize(id);
      versions.set(id, request.version);
      if (element !== undefined) {
        return {
          element,
          feedback: request.feedback,
          path: new ProgressivePreviewPath(element),
          version: request.version,
          pressureEnabled: element.kind === "stroke" && element.style.pressureEnabled,
        };
      }
      if (request.connected && now() >= deadline) {
        return false;
      }
    }
    return undefined;
  }
}

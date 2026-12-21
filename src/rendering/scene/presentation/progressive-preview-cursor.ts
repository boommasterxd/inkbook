import type {
  PendingPath,
  PreviewRequest,
  ProgressivePreviewTransform,
} from "./progressive-preview-request";
import { ProgressivePreviewPath } from "../content/progressive-preview-path";

// Changing a shared parent already repaints the entire run. Limit additional
// live outline replacements in that paint, without limiting a stationary pose.
const PRESSURE_REPAINTS_WITH_PARENT = 4;

/** Advances canonical snapshot preparation while preserving connected request order. */
export class ProgressivePreviewCursor {
  public remainingConnected = 0;
  #parentChanged = false;
  #remainingOutlines = Infinity;
  #position = 0;

  public noteSharedParent(
    feedback: ProgressivePreviewTransform,
    previous: PreviewRequest | undefined,
  ): void {
    this.#parentChanged =
      feedback.invertible === true && feedback.transform !== previous?.feedback?.transform;
  }

  public beginPublication(): void {
    this.#remainingOutlines = this.#parentChanged ? PRESSURE_REPAINTS_WITH_PARENT : Infinity;
    this.#parentChanged = false;
  }

  public publicationFull(path: PendingPath, published: boolean): boolean {
    return published && path.pressureEnabled && --this.#remainingOutlines === 0;
  }

  public retryPrevious(): void {
    this.#position -= 1;
  }

  public reset(): void {
    this.#position = 0;
    this.remainingConnected = 0;
    this.#parentChanged = false;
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

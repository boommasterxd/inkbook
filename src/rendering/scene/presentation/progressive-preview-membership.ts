import type { PreviewRequest } from "./progressive-preview-request";
import { appendFeedbackMembers } from "./preview-memory";

/** Snapshot membership is stable across pointer frames even as other roots enter the viewport. */
export class ProgressivePreviewMembership {
  readonly snapshots = new Set<string>();
  readonly #mounted = new Set<string>();
  #source: readonly string[] | undefined;
  #mountedSource: readonly string[] | undefined;
  #selection: ReadonlySet<string> | undefined;
  #snapshotBytes = 0;
  #mountedBytes = 0;

  public *replace(request: PreviewRequest, shared: boolean): Generator<void> {
    if (request.ids !== this.#source) {
      this.#source = undefined;
      this.snapshots.clear();
      this.#snapshotBytes = 0;
      for (const bytes of appendFeedbackMembers(this.snapshots, request.ids)) {
        this.#snapshotBytes += bytes;
        yield;
      }
      this.#source = request.ids;
    }
    this.#selection = shared ? request.feedback?.selection : undefined;
    const mounted = request.feedbackIds ?? request.ids;
    if (!shared && mounted !== this.#mountedSource) {
      this.#mountedSource = undefined;
      this.#mounted.clear();
      this.#mountedBytes = 0;
      for (const bytes of appendFeedbackMembers(this.#mounted, mounted)) {
        this.#mountedBytes += bytes;
        yield;
      }
      this.#mountedSource = mounted;
    }
  }

  public includes(id: string): boolean {
    return (this.#selection ?? this.#mounted).has(id);
  }

  public get bytes(): number {
    return this.#snapshotBytes + this.#mountedBytes;
  }

  public clear(): void {
    this.#mounted.clear();
    this.snapshots.clear();
    this.#source = undefined;
    this.#selection = undefined;
    this.#mountedSource = undefined;
    this.#snapshotBytes = 0;
    this.#mountedBytes = 0;
  }
}

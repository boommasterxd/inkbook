import type { SelectionPreviewFrameScheduler } from "./selection-preview-contracts";

/** Publishes at most one pending selection update per frame. */
export class SelectionPointerFrame {
  #handle: number | undefined;

  public constructor(private readonly scheduler: SelectionPreviewFrameScheduler | undefined) {}

  public request<Context>(apply: (context: Context) => void, context: Context): void {
    if (this.scheduler === undefined) {
      apply(context);
      return;
    }
    if (this.#handle !== undefined) {
      return;
    }
    let completedSynchronously = false;
    let handle = 0;
    handle = this.scheduler.requestFrame(() => {
      completedSynchronously = true;
      if (this.#handle === handle) {
        this.#handle = undefined;
      }
      apply(context);
    }, "input");
    if (!completedSynchronously) {
      this.#handle = handle;
    }
  }

  public cancel(): void {
    if (this.#handle !== undefined) {
      this.scheduler?.cancelFrame(this.#handle);
      this.#handle = undefined;
    }
  }
}

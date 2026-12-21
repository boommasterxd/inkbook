import type { MutableSceneInstrumentation } from "./types";
import type { PageV1 } from "../../domain/schema/public";
import { SceneBackgroundCache } from "./content/background-cache";
import type { SceneFrameWriter } from "./scene-frame-writer";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";

/** Owns presentation-only background coverage independently of viewport layout. */
export class SceneBackgroundController {
  public readonly cache = new SceneBackgroundCache();
  #pending: "page" | "zoom" | undefined = "page";
  #page: PageV1;
  #pageHeight = 1;
  #minimumBlockSize = 0;

  public constructor(
    page: PageV1,
    private readonly scheduler: WorkScheduler,
    private readonly instrumentation: MutableSceneInstrumentation,
  ) {
    this.#page = page;
  }

  public get dirty(): boolean {
    return this.#pending !== undefined;
  }

  public setPage(page: PageV1, height = this.#pageHeight): boolean {
    if (!Number.isFinite(height) || height <= 0) {
      throw new RangeError("Page height must be finite and positive.");
    }
    if (page === this.#page && height === this.#pageHeight) {
      return false;
    }
    this.#page = page;
    this.#pageHeight = height;
    this.#pending = "page";
    return true;
  }

  public setMinimumBlockSize(value: number): boolean {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError("Minimum background block size must be finite and non-negative.");
    }
    if (value === this.#minimumBlockSize) {
      return false;
    }
    this.#minimumBlockSize = value;
    this.#pending = "page";
    return true;
  }

  public invalidateZoom(): boolean {
    if (this.#minimumBlockSize > 0) {
      this.#pending = "page";
      return true;
    }
    if (this.#page.background.type !== "none") {
      this.#pending ??= "zoom";
    }
    return false;
  }

  /** Only the cached pattern's screen-space paint belongs to the camera write. */
  public writeZoom(writer: SceneFrameWriter, zoom: number): void {
    if (this.#pending === "zoom") {
      this.#apply(writer, zoom);
    }
  }

  public write(
    writer: SceneFrameWriter,
    zoom: number,
    deadline: number,
    allowAtomic: boolean,
  ): boolean {
    if (!this.dirty) {
      return false;
    }
    if (!allowAtomic && this.scheduler.now() >= deadline) {
      this.instrumentation.backgroundBudgetDeferrals += 1;
      return true;
    }
    this.#apply(writer, zoom);
    return false;
  }

  #apply(writer: SceneFrameWriter, zoom: number): void {
    writer.writeBackground(
      this.#page,
      Math.max(this.#pageHeight, this.#minimumBlockSize / zoom),
      zoom,
    );
    this.#pending = undefined;
  }
}

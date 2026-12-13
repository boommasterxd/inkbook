import { ManualFrameScheduler } from "../../../fixtures/obsidian/manual-frame-scheduler";
import { SharedFrameScheduler } from "../../../../src/domain/scheduling/shared-frame-scheduler";
import type { WorkScheduler } from "../../../../src/domain/scheduling/work-scheduler";

export class SimulatedFrameScheduler {
  readonly #frames = new ManualFrameScheduler();
  public readonly workScheduler: WorkScheduler;
  public time = 0;

  public constructor(frameBudgetMs = 8) {
    this.workScheduler = new SharedFrameScheduler({
      now: () => this.time,
      budgetMs: () => frameBudgetMs,
      frameIntervalMs: () => frameBudgetMs / 0.55,
      requestFrame: (callback) => this.#frames.requestFrame(callback),
      cancelFrame: (handle) => this.#frames.cancelFrame(handle),
      setTimer: () => 1,
      clearTimer: () => undefined,
      isHidden: () => false,
    });
  }

  public get pendingCount(): number {
    return this.#frames.pendingCount;
  }

  public runNext(): void {
    this.#frames.runNext(this.time);
  }

  public runAll(limit = 100): void {
    let frames = 0;
    while (this.pendingCount > 0) {
      if (frames >= limit) {
        throw new Error("Frame limit exceeded.");
      }
      this.runNext();
      if (this.pendingCount > 0) {
        this.time += 1_000 / 120;
      }
      frames += 1;
    }
  }
}

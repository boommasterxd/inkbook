import { INTERACTION_REFRESH_PROFILE } from "../../interaction-refresh-profile";
import { ManualFrameScheduler } from "../../../fixtures/obsidian/manual-frame-scheduler";
import { SharedFrameScheduler } from "../../../../src/domain/scheduling/shared-frame-scheduler";
import type { WorkScheduler } from "../../../../src/domain/scheduling/work-scheduler";

export class SimulatedFrameScheduler {
  readonly #frames = new ManualFrameScheduler();
  public readonly workScheduler: WorkScheduler;
  public time = 0;

  public constructor() {
    this.workScheduler = new SharedFrameScheduler({
      now: () => this.time,
      budgetMs: () => INTERACTION_REFRESH_PROFILE.interruptibleSliceDeadlineMs,
      frameIntervalMs: () => INTERACTION_REFRESH_PROFILE.frameDurationMs,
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
        this.time += INTERACTION_REFRESH_PROFILE.frameDurationMs;
      }
      frames += 1;
    }
  }
}

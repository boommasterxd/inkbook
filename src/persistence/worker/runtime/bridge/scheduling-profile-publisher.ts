import type { BridgeControl } from "./bridge-messages";
import type { WorkScheduler } from "../../../../domain/scheduling/work-scheduler";
import type { WorkerBridgeEndpoint } from "./worker-bridge-contracts";

export class SchedulingProfilePublisher {
  #published: string | undefined;

  public constructor(
    private readonly endpoint: WorkerBridgeEndpoint,
    private readonly scheduler: WorkScheduler,
    private readonly frameInterval: () => number,
  ) {}

  public publish(): void {
    const sliceMilliseconds = this.scheduler.budgetMs();
    const frameIntervalMilliseconds = this.frameInterval();
    if (
      !Number.isFinite(sliceMilliseconds) ||
      sliceMilliseconds <= 0 ||
      !Number.isFinite(frameIntervalMilliseconds) ||
      frameIntervalMilliseconds <= 0
    ) {
      throw new RangeError("Worker scheduling profile must contain positive finite times.");
    }
    const profile = `${sliceMilliseconds}:${frameIntervalMilliseconds}`;
    if (profile === this.#published) {
      return;
    }
    const message: BridgeControl = {
      action: "set-profile",
      frameIntervalMilliseconds,
      sliceMilliseconds,
      type: "inkbook-worker-control",
    };
    this.endpoint.postMessage(message, []);
    this.#published = profile;
  }
}

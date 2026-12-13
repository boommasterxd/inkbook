import { PortableMathRenderer } from "./portable-math-renderer";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";

export function createPortableMathRenderer(scheduler: WorkScheduler): PortableMathRenderer {
  return new PortableMathRenderer(scheduler);
}

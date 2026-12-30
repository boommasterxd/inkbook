import { CanonicalElementPathPreparation } from "../../../domain/geometry/canonical-element-path-preparation";
import type { StrokeElementV1 } from "../../../domain/schema/public";
import type { SvgPathPart } from "../../../domain/geometry/element-path";
import { closeIterator } from "../../scheduling/close-iterator";
import { strokeLocalGeometry } from "../../../domain/geometry/stroke-position";

interface Entry {
  stroke: StrokeElementV1;
  readonly parts: readonly SvgPathPart[];
  readonly bytes: number;
  retired: boolean;
}

const MAXIMUM_BYTES = 32 * 1024 * 1024;
const MAXIMUM_ENTRIES = 20_000;
type Admission = "fragment" | "scene";

/** Session-owned local contours survive placement changes without retaining unbounded history. */
export class StrokeShapeCache {
  readonly #entries = new Map<string, Entry>();
  #bytes = 0;
  #builds = 0;
  #retiredPointComparisons = 0;
  #lastBuiltId: string | undefined;
  #scanTail: { id: string; spareBytes: number } | undefined;
  public constructor(readonly mayRetain: (stroke: StrokeElementV1) => boolean = () => true) {}
  public get instrumentation() {
    return {
      shapeBuilds: this.#builds,
      shapeCacheBytes: this.#bytes,
      shapeCacheElements: this.#entries.size,
      retiredPointComparisons: this.#retiredPointComparisons,
    };
  }
  public resolve(stroke: StrokeElementV1): readonly SvgPathPart[] {
    const steps = this.resolveSteps(stroke);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    return step.value;
  }
  public *resolveSteps(
    stroke: StrokeElementV1,
    signal?: AbortSignal,
    admission: Admission = "fragment",
  ): Generator<void, readonly SvgPathPart[]> {
    const cached = yield* this.readSteps(stroke, signal);
    if (cached !== undefined) {
      return cached;
    }
    // Consecutive copies can have different IDs, placement and paint. Only borrow
    // locally built contours after comparing the complete local geometry.
    const local = strokeLocalGeometry(stroke);
    const prior =
      this.#lastBuiltId === undefined ? undefined : this.#entries.get(this.#lastBuiltId);
    const repeated =
      prior !== undefined &&
      !prior.retired &&
      prior.stroke.id !== stroke.id &&
      sameShapeFields(prior.stroke, local) &&
      (yield* this.#samePointValuesSteps(prior.stroke.points, local.points, signal, false));
    const parts = repeated ? prior.parts : yield* prepareStrokeShapeSteps(stroke, signal);
    signal?.throwIfAborted();
    if (!repeated) {
      this.#builds += 1;
    }
    if (this.mayRetain(stroke)) {
      this.#lastBuiltId = this.#retain(local, parts, admission) ? local.id : undefined;
    }
    return parts;
  }
  public read(stroke: StrokeElementV1): readonly SvgPathPart[] | undefined {
    const steps = this.readSteps(stroke);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    return step.value;
  }
  public *readSteps(
    stroke: StrokeElementV1,
    signal?: AbortSignal,
  ): Generator<void, readonly SvgPathPart[] | undefined> {
    signal?.throwIfAborted();
    const cached = this.#entries.get(stroke.id);
    if (cached === undefined) {
      return undefined;
    }
    const local = strokeLocalGeometry(stroke);
    if (
      sameShapeFields(cached.stroke, local) &&
      (cached.stroke.points === local.points ||
        (cached.retired &&
          (yield* this.#samePointValuesSteps(cached.stroke.points, local.points, signal))))
    ) {
      signal?.throwIfAborted();
      if (!this.mayRetain(stroke) || this.#entries.get(stroke.id) !== cached) {
        return cached.parts;
      }
      this.#entries.delete(stroke.id);
      cached.stroke = local;
      cached.retired = false;
      this.#entries.set(stroke.id, cached);
      return cached.parts;
    }
    return undefined;
  }
  /** Uses the same bounded canonical geometry steps as a cold scene path. */
  public async prepare(
    stroke: StrokeElementV1,
    context: { readonly signal: AbortSignal; checkpoint(): Promise<void> | undefined },
  ): Promise<readonly SvgPathPart[]> {
    const steps = this.resolveSteps(stroke, context.signal, "scene");
    try {
      for (;;) {
        context.signal.throwIfAborted();
        const pending = context.checkpoint();
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        context.signal.throwIfAborted();
        const step = steps.next();
        if (step.done) {
          return step.value;
        }
      }
    } finally {
      closeIterator(steps);
    }
  }
  /** A validated current-model contour produced by the active Store scene. */
  public seed(stroke: StrokeElementV1, d: string): void {
    if (!this.mayRetain(stroke)) {
      return;
    }
    const local = strokeLocalGeometry(stroke);
    const cached = this.#entries.get(stroke.id);
    if (cached?.stroke.points === local.points && sameShapeFields(cached.stroke, local)) {
      return;
    }
    this.#retain(local, [{ d, paint: "fill" }], "scene");
  }
  #retain(local: StrokeElementV1, parts: readonly SvgPathPart[], admission: Admission): boolean {
    const bytes =
      512 +
      local.id.length * 2 +
      parts.reduce((sum, part) => sum + 64 + part.d.length * 2, 0) +
      local.points.length * 8;
    this.remove(local.id);
    if (bytes > MAXIMUM_BYTES) {
      return false;
    }
    // At capacity, reuse one slot so consecutive copies can still share a contour.
    const tail = this.#scanTail;
    const useSlot =
      admission === "fragment" &&
      (this.#bytes + (tail?.spareBytes ?? 0) + bytes > MAXIMUM_BYTES ||
        this.#entries.size >= MAXIMUM_ENTRIES);
    let reservedBytes = 0;
    if (useSlot && tail !== undefined) {
      reservedBytes = this.#entries.get(tail.id)!.bytes + tail.spareBytes;
      this.remove(tail.id);
    }
    this.#entries.set(local.id, { stroke: local, parts, bytes, retired: false });
    this.#bytes += bytes;
    const bytePressure = this.#bytes > MAXIMUM_BYTES;
    while (this.#bytes > MAXIMUM_BYTES || this.#entries.size > MAXIMUM_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.remove(oldest);
    }
    if (useSlot) {
      // Only a byte eviction can grow this reservation. Never claim space freed by other edits.
      const spareBytes = bytePressure
        ? MAXIMUM_BYTES - this.#bytes
        : Math.max(0, reservedBytes - bytes);
      this.#scanTail = { id: local.id, spareBytes };
    }
    return true;
  }

  public remove(id: string): void {
    if (this.#scanTail?.id === id) {
      this.#scanTail = undefined;
    }
    if (this.#lastBuiltId === id) {
      this.#lastBuiltId = undefined;
    }
    const entry = this.#entries.get(id);
    if (entry !== undefined) {
      this.#bytes -= entry.bytes;
    }
    this.#entries.delete(id);
  }
  /** Keep removed geometry inside the existing LRU for a possible Undo. */
  public retire(id: string): void {
    const entry = this.#entries.get(id);
    if (entry !== undefined) {
      entry.retired = true;
    }
  }
  public ids(): IterableIterator<string> {
    return this.#entries.keys();
  }
  public clear(): void {
    this.#entries.clear();
    this.#scanTail = undefined;
    this.#lastBuiltId = undefined;
    this.#bytes = 0;
    this.#builds = 0;
    this.#retiredPointComparisons = 0;
  }
  *#samePointValuesSteps(
    left: StrokeElementV1["points"],
    right: StrokeElementV1["points"],
    signal?: AbortSignal,
    retired = true,
  ): Generator<void, boolean> {
    if (left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (retired) {
        this.#retiredPointComparisons += 1;
      }
      if (!Object.is(left[index], right[index])) {
        return false;
      }
      if ((index + 1) % 768 === 0) {
        signal?.throwIfAborted();
        yield;
      }
    }
    return true;
  }
}

/** Shared cold geometry producer for cache-backed and uncached element fragments. */
export function* prepareStrokeShapeSteps(
  stroke: StrokeElementV1,
  signal?: AbortSignal,
): Generator<void, readonly SvgPathPart[]> {
  const job = new CanonicalElementPathPreparation(stroke, undefined, "path-only");
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (job.stepOperation()) {
        return job.parts!;
      }
      yield;
    }
  } finally {
    job.cancel();
  }
}

function sameShapeFields(left: StrokeElementV1, right: StrokeElementV1): boolean {
  return (
    left.rotation === right.rotation &&
    (left.rotation === 0 || (left.pivot.x === right.pivot.x && left.pivot.y === right.pivot.y)) &&
    left.tool === right.tool &&
    left.style.width === right.style.width &&
    left.style.pressureEnabled === right.style.pressureEnabled
  );
}

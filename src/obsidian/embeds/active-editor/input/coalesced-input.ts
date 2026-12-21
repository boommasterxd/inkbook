import {
  ELEMENT_DRAG_THRESHOLD_PX,
  type PointerMoveAction,
} from "../../../../editor/input/input-types";
import {
  type InputState,
  type PointerSample,
  isValidPointerSample,
} from "../../../../editor/input/index";
import {
  hasPenContact,
  usesPenContactLifecycle,
} from "../../../../editor/input/pointer-validation";
import type { GesturePreview } from "../../../../editor/gestures/public";
import type { GesturePreviewStart } from "../../../../editor/gestures/public";
import type { WorkPriority } from "../../../../domain/scheduling/work-scheduler";

// A frame batch is bounded independently of the lifetime capacity of one stroke.
const MAX_COALESCED_SAMPLES = 4096;

export type CoalescedCreationSample = GesturePreviewStart["pointer"] & {
  readonly time: number;
};

interface CoalescedGesturePreview extends GesturePreview {
  /** The preview owns its frame and consumes the last validated sample of each incoming batch. */
  readonly latestBatchSampleOnly?: boolean;
  updateSamples(samples: readonly CoalescedCreationSample[]): void;
}

interface RawSamplePreview extends GesturePreview {
  observeInputSamples(samples: readonly CoalescedCreationSample[]): void;
}

function observesRawSamples(preview: GesturePreview): preview is RawSamplePreview {
  return "observeInputSamples" in preview && typeof preview.observeInputSamples === "function";
}

export type CoalescedFrameSampleMode = "latest" | "preserve";

export interface CoalescedFramePreview extends CoalescedGesturePreview {
  readonly frameSampleMode: CoalescedFrameSampleMode;
}

export interface CoalescedFrameScheduler {
  cancelFrame(handle: number): void;
  requestFrame(callback: FrameRequestCallback, priority?: WorkPriority): number;
}

function updateGesturePreview(
  preview: GesturePreview,
  samples: readonly CoalescedCreationSample[],
): void {
  if (samples.length === 0) {
    return;
  }
  if (isCoalescedGesturePreview(preview)) {
    preview.updateSamples(samples);
    return;
  }
  for (const sample of samples) {
    preview.update(sample);
  }
}

function isCoalescedGesturePreview(preview: GesturePreview): preview is CoalescedGesturePreview {
  return "updateSamples" in preview && typeof preview.updateSamples === "function";
}

export interface CoalescedPointerInputOptions {
  readonly dispatchMove: (pointer: PointerSample) => void;
  readonly frameScheduler?: CoalescedFrameScheduler;
  readonly now: () => number;
  readonly project: (event: CoalescedPointerSampleEvent) => PointerSample;
}

export type CoalescedPointerSampleEvent = Pick<
  PointerEvent,
  "buttons" | "clientX" | "clientY" | "pointerId" | "pointerType" | "pressure" | "timeStamp"
>;

export interface CoalescedPointerEvent extends CoalescedPointerSampleEvent {
  getCoalescedEvents?(): readonly CoalescedPointerSampleEvent[];
}

function validSampleTime(time: number, previous: number): boolean {
  return Number.isFinite(time) && time >= 0 && time >= previous;
}

/** Browsers may already include the dispatched event at the end of the batch. */
function appendDispatchedSample(
  samples: CoalescedCreationSample[],
  pointer: PointerSample,
  time: number,
): void {
  const last = samples[samples.length - 1];
  if (last !== undefined && last.time === time && samePointer(last, pointer)) {
    return;
  }
  if (samples.length === MAX_COALESCED_SAMPLES) {
    samples.pop();
  }
  samples.push({ ...pointer, time });
}

export class CoalescedPointerInput {
  readonly #dispatchMove: (pointer: PointerSample) => void;
  readonly #frameScheduler: CoalescedFrameScheduler | undefined;
  readonly #now: () => number;
  #pending: readonly CoalescedCreationSample[] | undefined;
  readonly #project: CoalescedPointerInputOptions["project"];

  public constructor(options: CoalescedPointerInputOptions) {
    this.#dispatchMove = options.dispatchMove;
    this.#frameScheduler = options.frameScheduler;
    this.#now = options.now;
    this.#project = options.project;
  }

  /**
   * Validates the complete batch before dispatch, including filtered terminal pen samples.
   * The synchronous observer borrows projected samples after the latest-sample move dispatch.
   */
  public dispatch(
    event: CoalescedPointerEvent,
    penContactOnly = false,
    observeSamples?: (samples: readonly CoalescedCreationSample[]) => void,
  ): boolean {
    const source = coalescedEvents(event);
    if (source === null) {
      return false;
    }
    const expected = this.#projectSample(event);
    if (expected === null) {
      return false;
    }
    const pending = this.#validatedSamples(source, expected, event, penContactOnly);
    if (pending === null) {
      return false;
    }
    this.#pending = pending;
    const pointer = this.#pending[this.#pending.length - 1];
    try {
      if (pointer !== undefined) {
        this.#dispatchMove(pointer);
      }
      observeSamples?.(pending);
    } finally {
      this.#pending = undefined;
    }
    return pointer !== undefined || penContactOnly;
  }

  /** Borrows only the validated batch during its single synchronous move dispatch. */
  public moveAction(pointer: PointerSample, state: InputState): PointerMoveAction {
    const action: PointerMoveAction = { type: "pointer-move", ...pointer };
    const { interaction } = state;
    if (
      (interaction?.phase !== "select-pending" &&
        interaction?.phase !== "element-move" &&
        interaction?.phase !== "secondary-pending") ||
      interaction.previewStarted ||
      interaction.pointerId !== pointer.pointerId
    ) {
      return action;
    }
    let maximum = 0;
    let secondaryAxisPoint: PointerMoveAction["secondaryAxisPoint"];
    for (const sample of this.#pending ?? []) {
      const movement = Math.hypot(sample.x - interaction.start.x, sample.y - interaction.start.y);
      maximum = Math.max(maximum, movement);
      if (
        interaction.phase === "secondary-pending" &&
        secondaryAxisPoint === undefined &&
        movement > ELEMENT_DRAG_THRESHOLD_PX
      ) {
        secondaryAxisPoint = { x: sample.x, y: sample.y };
      }
    }
    return {
      ...action,
      maximumMovement: maximum,
      ...(secondaryAxisPoint === undefined ? {} : { secondaryAxisPoint }),
    };
  }

  public wrap(preview: GesturePreview): GesturePreview {
    return this.wrapProjected(preview, (sample) => sample);
  }

  public wrapProjected(
    preview: GesturePreview,
    project: (sample: CoalescedCreationSample) => CoalescedCreationSample,
  ): GesturePreview {
    const frame = isCoalescedFramePreview(preview)
      ? new CoalescedPreviewFrame(preview, project, this.#frameScheduler)
      : null;
    const latestOnly = isCoalescedGesturePreview(preview) && preview.latestBatchSampleOnly === true;
    return {
      commit: () => {
        frame?.flush();
        return preview.commit();
      },
      revert: () => {
        frame?.discard();
        preview.revert();
      },
      update: (pointer) => {
        const samples = this.#pending;
        const incoming = samples ?? [{ ...pointer, time: this.#now() }];
        if (observesRawSamples(preview)) {
          preview.observeInputSamples(incoming);
        }
        if (frame !== null) {
          frame.update(incoming);
        } else if (latestOnly) {
          const latest = incoming[incoming.length - 1];
          if (latest !== undefined) {
            preview.update(project(latest));
          }
        } else {
          updateGesturePreview(preview, incoming.map(project));
        }
      },
    };
  }

  #validatedSamples(
    source: readonly CoalescedPointerSampleEvent[],
    expected: PointerSample,
    dispatchedEvent: CoalescedPointerSampleEvent,
    penContactOnly: boolean,
  ): readonly CoalescedCreationSample[] | null {
    const samples: CoalescedCreationSample[] = [];
    let previousTime = Number.NEGATIVE_INFINITY;
    try {
      const dispatchedTime = dispatchedEvent.timeStamp;
      if (dispatchedEvent.pointerId !== expected.pointerId) {
        return null;
      }
      for (let index = 0; index < source.length; index += 1) {
        const event = source[index];
        if (event === undefined || event.pointerId !== expected.pointerId) {
          return null;
        }
        const time = event.timeStamp;
        if (!validSampleTime(time, previousTime)) {
          return null;
        }
        const pointer = event === dispatchedEvent ? expected : this.#project(event);
        if (
          !isValidPointerSample(pointer) ||
          pointer.pointerId !== expected.pointerId ||
          pointer.pointerType !== expected.pointerType
        ) {
          return null;
        }
        if (!penContactOnly || hasPenContact(event)) {
          samples.push({ ...pointer, time });
        }
        previousTime = time;
      }
      if (!validSampleTime(dispatchedTime, previousTime)) {
        return null;
      }
      if (!penContactOnly || hasPenContact(dispatchedEvent)) {
        appendDispatchedSample(samples, expected, dispatchedTime);
      }
    } catch {
      return null;
    }
    return samples;
  }

  #projectSample(event: CoalescedPointerSampleEvent): PointerSample | null {
    try {
      const pointer = this.#project(event);
      return isValidPointerSample(pointer) ? pointer : null;
    } catch {
      return null;
    }
  }
}

class CoalescedPreviewFrame {
  readonly #preview: CoalescedFramePreview;
  readonly #project: (sample: CoalescedCreationSample) => CoalescedCreationSample;
  readonly #scheduler: CoalescedFrameScheduler | undefined;
  #frameHandle: number | undefined;
  #pending: CoalescedCreationSample[] = [];

  public constructor(
    preview: CoalescedFramePreview,
    project: (sample: CoalescedCreationSample) => CoalescedCreationSample,
    scheduler: CoalescedFrameScheduler | undefined,
  ) {
    this.#preview = preview;
    this.#project = project;
    this.#scheduler = scheduler;
  }

  public update(samples: readonly CoalescedCreationSample[]): void {
    if (samples.length === 0) {
      return;
    }
    if (this.#preview.frameSampleMode === "latest") {
      this.#pending.length = 1;
      this.#pending[0] = samples[samples.length - 1]!;
    } else {
      appendFrameSamples(this.#pending, samples);
    }
    if (this.#scheduler === undefined) {
      this.flush();
      return;
    }
    if (this.#frameHandle !== undefined) {
      return;
    }
    let completedSynchronously = false;
    let handle = 0;
    handle = this.#scheduler.requestFrame(() => {
      completedSynchronously = true;
      if (this.#frameHandle === handle) {
        this.#frameHandle = undefined;
      }
      this.#publish();
    }, "input");
    if (!completedSynchronously) {
      this.#frameHandle = handle;
    }
  }

  public flush(): void {
    this.#cancelFrame();
    this.#publish();
  }

  public discard(): void {
    this.#cancelFrame();
    this.#pending = [];
  }

  #cancelFrame(): void {
    if (this.#frameHandle === undefined) {
      return;
    }
    this.#scheduler?.cancelFrame(this.#frameHandle);
    this.#frameHandle = undefined;
  }

  #publish(): void {
    const samples = this.#pending;
    if (samples.length === 0) {
      return;
    }
    this.#pending = [];
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = this.#project(samples[index]!);
    }
    this.#preview.updateSamples(samples);
  }
}

function isCoalescedFramePreview(preview: GesturePreview): preview is CoalescedFramePreview {
  return (
    isCoalescedGesturePreview(preview) &&
    "frameSampleMode" in preview &&
    (preview.frameSampleMode === "latest" || preview.frameSampleMode === "preserve")
  );
}

function appendFrameSamples(
  current: CoalescedCreationSample[],
  incoming: readonly CoalescedCreationSample[],
): void {
  const length = current.length + incoming.length;
  if (length <= MAX_COALESCED_SAMPLES) {
    for (const sample of incoming) {
      current.push(sample);
    }
    return;
  }
  // The chosen index is always at or ahead of the write cursor, so the
  // same evenly spaced samples can be compacted in the frame's owned array.
  const previous = current.length;
  for (let index = 0; index < MAX_COALESCED_SAMPLES; index += 1) {
    const source = Math.round((index * (length - 1)) / (MAX_COALESCED_SAMPLES - 1));
    current[index] = source < previous ? current[source]! : incoming[source - previous]!;
  }
}

function samePointer(left: PointerSample, right: PointerSample): boolean {
  return (
    left.pointerId === right.pointerId &&
    left.pointerType === right.pointerType &&
    left.x === right.x &&
    left.y === right.y &&
    left.pressure === right.pressure
  );
}

function coalescedEvents(
  event: CoalescedPointerEvent,
): readonly CoalescedPointerSampleEvent[] | null {
  if (typeof event.getCoalescedEvents !== "function") {
    return [];
  }
  try {
    const samples = event.getCoalescedEvents();
    return Array.isArray(samples) && samples.length <= MAX_COALESCED_SAMPLES ? samples : null;
  } catch {
    return null;
  }
}

/** Terminal pen gestures admit contact samples, never a displaced lift/hover position. */
export function filtersPenRelease(
  event: PointerEvent,
  interaction: InputState["interaction"],
): boolean {
  return (
    interaction !== undefined &&
    interaction.phase !== "pinch" &&
    usesPenContactLifecycle(event, "normal", interaction) &&
    interaction.pointerId === event.pointerId &&
    (interaction.phase === "select-pending" ||
      interaction.phase === "element-move" ||
      interaction.phase === "lasso" ||
      interaction.phase === "eraser-gesture" ||
      (interaction.phase === "tool-gesture" && interaction.tool === "draw"))
  );
}

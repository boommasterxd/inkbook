import type { EditableDocumentModel } from "../document-session/document-model-port";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { SelectedElementGeometry } from "../../../editor/selection/public";
import type { TextReflow } from "../../../editor/selection/transform/text-reflow-session";
import type { TransformSliceScheduler } from "../../../editor/selection/transform/transforms";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { createSelectionStyleReplacementSteps } from "./controller-styles";

export interface StyleReplacementRequest {
  readonly selection: ReadonlySet<string>;
  readonly controlId: string;
  readonly value: boolean | number | string;
  readonly isCurrent: () => boolean;
}

export interface PreparedStyleReplacement {
  readonly previous: readonly InkElementV1[];
  readonly replacements: readonly InkElementV1[];
  readonly changed: boolean;
  readonly selected: readonly SelectedElementGeometry[];
  readonly mutationVersion: number;
  readonly revision: number;
}

/** Shared preparation for local slider feedback and its one authoritative commit. */
export async function prepareStyleReplacement(
  request: StyleReplacementRequest,
  options: {
    readonly model: EditableDocumentModel;
    readonly reflow: TextReflow | undefined;
    readonly scheduler: WorkScheduler;
    readonly signal: AbortSignal;
    readonly isCancelled: () => boolean;
  },
): Promise<PreparedStyleReplacement | null> {
  const { model, signal } = options;
  let { revision } = model;
  const { mutationVersion } = model.store;
  const cancelled = () =>
    signal.aborted ||
    options.isCancelled() ||
    !request.isCurrent() ||
    model.revision !== revision ||
    model.store.mutationVersion !== mutationVersion;
  const scheduler: TransformSliceScheduler = {
    isCancelled: cancelled,
    shouldYield: () => options.scheduler.shouldYield(),
    yieldControl: () => options.scheduler.checkpoint(signal, "frame") ?? Promise.resolve(),
  };
  const previous: InkElementV1[] = [];
  const geometry: SelectedElementGeometry[] = [];
  function* selected() {
    for (const id of request.selection) {
      const record = model.store.get(id);
      if (!record) {
        throw new RangeError("Style selection is stale.");
      }
      if (record.element.locked === true) {
        continue;
      }
      previous.push(record.element);
      geometry.push({ element: record.element, bounds: record.bounds });
      yield record.element;
    }
  }
  const steps = createSelectionStyleReplacementSteps(selected(), request.controlId, request.value);
  let step: ReturnType<typeof steps.next>;
  do {
    if (cancelled()) {
      return null;
    }
    if (scheduler.shouldYield()) {
      // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
      await scheduler.yieldControl();
    }
    if (cancelled()) {
      return null;
    }
    step = steps.next();
  } while (!step.done);
  const replacements: InkElementV1[] = [];
  for (const [index, element] of (step.value?.replacements ?? previous).entries()) {
    if (cancelled()) {
      return null;
    }
    if (element.kind === "text" && element !== previous[index] && options.reflow) {
      // oxlint-disable-next-line no-await-in-loop -- Reflow can register fonts and advance the document revision.
      replacements.push(await options.reflow(element, signal));
    } else {
      replacements.push(element);
    }
    if (model.store.mutationVersion !== mutationVersion) {
      return null;
    }
    ({ revision } = model);
  }
  return cancelled()
    ? null
    : {
        previous,
        replacements,
        selected: geometry,
        changed: step.value !== null,
        revision,
        mutationVersion,
      };
}

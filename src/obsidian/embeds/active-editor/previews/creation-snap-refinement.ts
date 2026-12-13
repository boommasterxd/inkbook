import type { ActiveEditorHistory, RefinableElementCreate } from "../history";
import type { EndpointConnectionV1, InkElementV1, PointV1 } from "../../../../domain/schema/public";
import type { CreationPreviewRenderer } from "./creation-preview-types";
import type { EditableDocumentModel } from "../../document-session/document-model-port";
import type { ElementRecord } from "../../../../domain/store/types";
import type { GesturePreviewStart } from "../../../../editor/gestures/public";
import type { SnapCandidate } from "../../../../editor/snapping/snap-candidate";
import { resolvePointAngleSnap } from "../../../../editor/selection/public";

interface CreationSnapRefinement {
  readonly history: ActiveEditorHistory;
  readonly model: EditableDocumentModel | undefined;
  readonly signal: AbortSignal | undefined;
  readonly cancel: () => void;
  readonly cancelLookup: () => void;
  readonly clearStroke: () => void;
  readonly isCurrent: () => boolean;
  readonly renderer: CreationPreviewRenderer;
  readonly updateLookup: (geometryVersion: number) => void;
  readonly settle: () => Promise<boolean>;
  readonly refinedElement: () => InkElementV1;
}

export function commitPendingCreationSnap(
  element: InkElementV1,
  options: CreationSnapRefinement,
): { readonly committed: boolean; readonly completion: Promise<boolean> | undefined } {
  const clearPreview = () => {
    options.cancelLookup();
    options.renderer.setLivePath(null);
    options.clearStroke();
  };
  let retained: RefinableElementCreate | null;
  try {
    retained = options.history.createRefinable(element, options.cancel);
  } catch (error) {
    clearPreview();
    throw error;
  }
  if (retained === null) {
    clearPreview();
    return { committed: false, completion: undefined };
  }
  options.renderer.commitLivePath(element.id);
  options.clearStroke();
  const { model } = options;
  const original = model?.store.get(element.id);
  if (model === undefined || original === undefined) {
    retained.finish();
    options.cancelLookup();
    return { committed: true, completion: Promise.resolve(false) };
  }
  options.updateLookup(original.geometryVersion);
  return { committed: true, completion: refineSnap(options, model, retained, original) };
}

async function refineSnap(
  options: CreationSnapRefinement,
  model: EditableDocumentModel,
  retained: RefinableElementCreate,
  original: ElementRecord,
): Promise<boolean> {
  const release = model.beginInteractiveOperation?.();
  const { signal, cancel } = options;
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) {
    cancel();
  }
  const cancelled = () =>
    !options.isCurrent() ||
    model.store.get(original.element.id) !== original ||
    !model.store.beginDependents(original.element.id).next().done;
  try {
    if (cancelled() || !(await options.settle())) {
      return false;
    }
    const element = options.refinedElement();
    if (cancelled() || !retained.canRefine(element)) {
      return false;
    }
    const prepared = await model.prepareElementReplacement([element], { isCancelled: cancelled });
    if (prepared.token === null || cancelled() || !retained.canRefine(element)) {
      return false;
    }
    const status = model.commitPreparedElementReplacement(prepared.token);
    if (status !== "committed" && status !== "noop") {
      return false;
    }
    return retained.acceptRefinement(element);
  } catch {
    return false;
  } finally {
    signal?.removeEventListener("abort", cancel);
    retained.finish();
    options.cancelLookup();
    release?.();
  }
}

export function supportsConnections(tool: GesturePreviewStart["tool"]): tool is "arrow" | "line" {
  return tool === "line" || tool === "arrow";
}

export function supportsAngleSnapping(tool: GesturePreviewStart["tool"]): boolean {
  return supportsConnections(tool) || tool === "straight-highlighter";
}

export function isFreehand(tool: GesturePreviewStart["tool"]): tool is "draw" | "highlighter" {
  return tool === "draw" || tool === "highlighter";
}

export function snapConnection(candidate: SnapCandidate | null): EndpointConnectionV1 | null {
  return candidate === null ? null : { anchor: candidate.anchor, targetId: candidate.targetId };
}

export function resolveCreationAngleSnap(origin: PointV1, point: PointV1, zoom: number) {
  return resolvePointAngleSnap({ origin, point, snapPixels: 5, stepDegrees: 90, zoom });
}

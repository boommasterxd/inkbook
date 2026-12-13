import type {
  ConnectedSelectionPreview,
  ConnectedSelectionPreviewSession,
  SelectionPreviewTransform,
} from "../../../../editor/selection/public";
import { LockedElementMutationError } from "../../../../domain/store/public";
import type { SelectionPreviewOptions } from "./selection-preview-contracts";

export function renderMoveConnectedElements(
  renderer: SelectionPreviewOptions["renderer"],
  connectedPreview: ConnectedSelectionPreviewSession,
  transform: SelectionPreviewTransform,
  version: number,
): ConnectedSelectionPreview {
  if (renderer.setElementPreviews === undefined) {
    return { elements: [], selectedPreviewIds: new Set() };
  }
  try {
    const connected = connectedPreview.update(transform);
    renderer.setElementPreviews(connected.elements, version);
    if (connected.progressive !== undefined) {
      renderer.setProgressiveElementPreviews?.(
        connected.progressive.ids,
        connected.progressive.materialize,
        version,
        undefined,
        "connected",
      );
    }
    return connected;
  } catch (error: unknown) {
    if (error instanceof LockedElementMutationError) {
      throw error;
    }
    if (!(error instanceof RangeError)) {
      throw error;
    }
    renderer.setElementPreviews([], version);
    return { elements: [], selectedPreviewIds: new Set() };
  }
}

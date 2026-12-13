import type { InkbookCommandAction } from "../../commands";
import type { PresentationAttachment } from "../presentation/presentation-port";
import type { WorkspaceEditorCoordinatorSnapshot } from "../../../editor/session/workspace-editor-coordinator-types";
import type { WorkspaceMountedPresentation } from "./workspace-load-recovery";
import { presentationAttachmentKey } from "../presentation/presentation-port";

export function executeWorkspaceSceneAction(
  action: Exclude<InkbookCommandAction, "lock">,
  snapshot: WorkspaceEditorCoordinatorSnapshot,
  presentations: ReadonlyMap<string, WorkspaceMountedPresentation>,
): void {
  const scene = activeWorkspaceScene(snapshot, presentations);
  if (scene === undefined || !scene.isActionAvailable(action)) {
    throw new Error(`Inkbook action is unavailable: ${action}`);
  }
  scene.executeAction(action);
}

export function activeWorkspaceScene(
  snapshot: WorkspaceEditorCoordinatorSnapshot,
  presentations: ReadonlyMap<string, WorkspaceMountedPresentation>,
): WorkspaceMountedPresentation["scene"] {
  const attachment = snapshot.current?.attachment;
  return attachment === undefined
    ? undefined
    : presentations.get(presentationAttachmentKey(attachment))?.scene;
}

export function recordWorkspaceMarkdownHistory(
  snapshot: WorkspaceEditorCoordinatorSnapshot,
  presentations: ReadonlyMap<string, WorkspaceMountedPresentation>,
  change: { readonly sourcePath: string; readonly pane: HTMLElement },
): boolean {
  const { current } = snapshot;
  if (current?.phase !== "active" || current.attachment === undefined) {
    return false;
  }
  const mounted = presentations.get(presentationAttachmentKey(current.attachment));
  if (
    mounted !== undefined &&
    ownsMarkdownEditorChange(mounted.attachment, change.sourcePath, change.pane)
  ) {
    mounted.scene?.recordMarkdownHistory();
    return true;
  }
  return false;
}

export function ownsMarkdownEditorChange(
  attachment: PresentationAttachment,
  sourcePath: string,
  pane: HTMLElement,
): boolean {
  return (
    attachment.embedReference.sourcePath === sourcePath &&
    (pane === attachment.root || pane.contains(attachment.root))
  );
}

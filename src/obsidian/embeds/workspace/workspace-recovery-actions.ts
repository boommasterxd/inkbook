import {
  type HeadlessRecoveryActions,
  type HeadlessRecoveryNotice,
  showAttachedRecoveryPanel,
} from "./recovery-notice";
import type { Localization } from "../../../domain/localization";
import type { ObsidianEmbedActions } from "../../commands";
import type { WorkspaceEditorCoordinator } from "../../../editor/session/workspace-editor-coordinator";
import type { WorkspaceFeedbackRouter } from "./workspace-feedback-router";
import type { WorkspaceMountedPresentation } from "./workspace-load-recovery";

export function showWorkspaceAttachedRecovery(options: {
  readonly mounted: WorkspaceMountedPresentation;
  readonly coordinator: WorkspaceEditorCoordinator;
  readonly embedActions: ObsidianEmbedActions;
  readonly localization: Localization | undefined;
  readonly setActive: () => void;
  readonly updateSavedCopyPreview: (savedPath: string) => void;
}): void {
  const { coordinator, mounted } = options;
  mounted.savingFeedback?.finish();
  mounted.savingFeedback = undefined;
  mounted.scene?.restoreAfterFailedLock();
  mounted.recovery?.close();
  const recovery = showAttachedRecoveryPanel(
    mounted.attachment.root,
    {
      cancel: () => {
        if (!coordinator.cancelAttachedRecovery()) {
          return false;
        }
        mounted.scene?.enableInput();
        options.setActive();
        return true;
      },
      retry: () => {
        mounted.savingFeedback = mounted.feedback.begin("saving");
        const started = coordinator.retryRecovery();
        if (!started) {
          mounted.savingFeedback.finish();
          mounted.savingFeedback = undefined;
        }
        return started;
      },
      saveLocalCopy: async () =>
        (
          await coordinator.resolveRecovery("save-local-copy", {
            replaceMarkdownTarget: async (savedPath, isCurrent) => {
              const replaced = await options.embedActions.replaceEmbedTarget(
                mounted.attachment.embedReference,
                savedPath,
                isCurrent,
              );
              if (replaced && isCurrent()) {
                options.updateSavedCopyPreview(savedPath);
              }
              return replaced;
            },
          })
        ).confirmed,
    },
    () => {
      if (mounted.recovery === recovery) {
        mounted.recovery = undefined;
      }
    },
    options.localization,
  );
  mounted.recovery = recovery;
}

export function createHeadlessRecoveryActions(
  coordinator: WorkspaceEditorCoordinator,
  reportSavedPath: (savedPath: string) => void,
): HeadlessRecoveryActions {
  return {
    reloadExternal: async () => (await coordinator.resolveRecovery("reload-external")).confirmed,
    retry: () => coordinator.retryRecovery(),
    saveLocalCopy: async () =>
      (
        await coordinator.resolveRecovery("save-local-copy", {
          reportSavedPath,
        })
      ).confirmed,
  };
}

export function showWorkspaceHeadlessRecovery(options: {
  readonly coordinator: WorkspaceEditorCoordinator;
  readonly documentId: string;
  readonly feedback: WorkspaceFeedbackRouter;
  readonly openRecovery: (actions: HeadlessRecoveryActions) => HeadlessRecoveryNotice;
}): HeadlessRecoveryNotice {
  const actions = createHeadlessRecoveryActions(options.coordinator, () =>
    options.feedback.showRecoveryCopySaved(options.documentId),
  );
  return options.openRecovery(actions);
}

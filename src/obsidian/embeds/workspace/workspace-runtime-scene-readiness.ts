import {
  type PresentationAttachment,
  presentationAttachmentKey,
} from "../presentation/presentation-port";
import type { WorkspaceActivation, WorkspaceMountedPresentation } from "./workspace-load-recovery";
import {
  type WorkspaceActiveSceneOptions,
  createWorkspaceActiveScene,
} from "./workspace-active-scene";
import type { ActiveInkbookScene } from "../active-scene/active-scene";
import type { ColorSchemeBroadcaster } from "../../theme/color-scheme";
import type { WorkspaceEditorCoordinatorSnapshot } from "../../../editor/session/workspace-editor-coordinator-types";
import { prepareEditorChrome } from "../active-scene/editor-chrome-loader";

interface SceneMount {
  disposeScheme: (() => void) | undefined;
  scene: ActiveInkbookScene | undefined;
}

function observeActiveSceneReadiness(options: {
  readonly isCurrent: () => boolean;
  readonly mounted: SceneMount;
  readonly onFailure: () => void;
  readonly onReady: () => void;
  readonly scene: ActiveInkbookScene;
}): Promise<void> {
  return options.scene.ready
    .then((ready) => {
      if (ready && options.isCurrent()) {
        options.onReady();
      }
    })
    .catch(() => {
      if (!options.isCurrent()) {
        return;
      }
      options.mounted.disposeScheme?.();
      options.mounted.disposeScheme = undefined;
      options.scene.dispose();
      options.mounted.scene = undefined;
      options.onFailure();
    });
}

export async function mountWorkspaceActiveScene(
  options: WorkspaceActiveSceneOptions & {
    readonly mounted: SceneMount;
    readonly onFailure: () => void;
    readonly onReady: () => void;
    readonly colorScheme: ColorSchemeBroadcaster;
    readonly isActivationCurrent: () => boolean;
  },
): Promise<void> {
  await options.editorContext.model.preparePendingInput?.();
  if (!options.isActivationCurrent()) {
    return;
  }
  const { mounted } = options;
  const previous = mounted.scene;
  if (previous !== undefined) {
    try {
      await previous.finishLock();
    } catch (error: unknown) {
      if (!options.isActivationCurrent()) {
        return;
      }
      throw error;
    }
    if (!options.isActivationCurrent()) {
      return;
    }
    if (mounted.scene !== undefined && mounted.scene !== previous) {
      return;
    }
    previous.dispose();
  }
  mounted.disposeScheme?.();
  const scene = createWorkspaceActiveScene(options);
  mounted.scene = scene;
  mounted.disposeScheme = options.colorScheme.subscribe((scheme) => scene.setScheme(scheme));
  return observeActiveSceneReadiness({
    ...options,
    scene,
    isCurrent: () => options.isActivationCurrent() && options.isCurrent(scene),
  });
}

export function isCurrentPresentationActivation(
  snapshot: WorkspaceEditorCoordinatorSnapshot,
  attachment: PresentationAttachment,
  sessionId: string,
): boolean {
  const { current } = snapshot;
  return (
    !snapshot.disposed &&
    current?.phase === "active" &&
    current.sessionId === sessionId &&
    current.documentId === attachment.documentId &&
    current.attachment !== undefined &&
    presentationAttachmentKey(current.attachment) === presentationAttachmentKey(attachment)
  );
}

export function beginWorkspaceActivation(
  mounted: WorkspaceMountedPresentation,
  autoActivationAttempt: number | undefined,
): WorkspaceActivation | undefined {
  if (mounted.activation !== undefined) {
    if (autoActivationAttempt !== undefined) {
      mounted.activation.autoActivationAttempt = autoActivationAttempt;
    }
    return undefined;
  }
  mounted.loadError?.close();
  mounted.loadError = undefined;
  const preparation = prepareEditorChrome(mounted.attachment.root.ownerDocument.defaultView);
  const activation: WorkspaceActivation = {
    autoActivationAttempt,
    feedback: activationFeedback(mounted, autoActivationAttempt),
    release: () => {
      preparation.release();
      if (mounted.activation === activation) {
        delete mounted.activation;
      }
    },
  };
  mounted.activation = activation;
  return activation;
}

function activationFeedback(
  mounted: WorkspaceMountedPresentation,
  autoActivationAttempt: number | undefined,
): WorkspaceActivation["feedback"] {
  if (mounted.savingFeedback !== undefined) {
    return undefined;
  }
  if (autoActivationAttempt === undefined) {
    return mounted.feedback.begin("opening");
  }
  return mounted.feedback.begin("loading");
}

/** Initial insertion waits for width measurement; ordinary unlocking waits for the preview. */
export async function presentationActivationReady(
  attachment: PresentationAttachment,
): Promise<boolean> {
  return attachment.initialEntrance?.activationReady ?? attachment.whenPresented ?? true;
}

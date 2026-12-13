import type { ActiveEditorClipboardOptions } from "./controller-clipboard";
import type { ActiveEditorHistory } from "./history";
import type { ActiveImageSessionOptions } from "./image-session";
import type { EditableDocumentModel } from "../document-session/document-model-port";
import type { ElementSceneStore } from "./scene-store";
import type { InkbookFeedbackCode } from "../../feedback";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface ActiveEditorActionsOptions extends Pick<
  ActiveImageSessionOptions,
  "onImportImages" | "onCropImage"
> {
  readonly finishText?: () => Promise<boolean>;
  readonly copyTextFieldsAsText?: boolean;
  readonly onPasteText?: ActiveEditorClipboardOptions["onPasteText"];
  readonly confirmEraseAll?: ((signal: AbortSignal) => Promise<boolean>) | undefined;
  readonly currentSelection: () => ReadonlySet<string>;
  readonly history: ActiveEditorHistory;
  readonly isAttached: () => boolean;
  readonly isEnabled: () => boolean;
  readonly model: EditableDocumentModel;
  readonly onCopyEmbed: () => void;
  readonly onDeleteEmbed: () => void;
  readonly onFeedback?: (code: InkbookFeedbackCode) => void;
  readonly onPasteCommitted: () => void;
  readonly onPendingChanged: (pending: boolean) => void;
  readonly onStateChanged: () => void;
  readonly ownerWindow: Window;
  readonly workScheduler: WorkScheduler;
  readonly renderer: NonNullable<ActiveImageSessionOptions["renderer"]> & {
    setElementFade(ids: readonly string[], durationMs: number): void;
    clearElementFade(ids: readonly string[]): void;
  };
  readonly sceneStore: ElementSceneStore;
  readonly setSelection: (selection: ReadonlySet<string>) => void;
  readonly visibleCenter: () => { readonly x: number; readonly y: number };
  readonly lastSessionPointer: () => { readonly x: number; readonly y: number } | null;
}

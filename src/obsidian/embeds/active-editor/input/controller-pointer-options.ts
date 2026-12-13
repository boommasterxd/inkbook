import type { InputAction, InputState, PointerSample } from "../../../../editor/input/index";
import type { ActiveEditorHandleInteraction } from "../previews/handle-interaction";
import type { ActiveEditorMenuController } from "../controller-menu";
import type { ActiveEditorNavigation } from "../navigation/navigation";
import type { ActiveToolCursorController } from "./tool-cursor-controller";
import type { CoalescedPointerInput } from "./coalesced-input";
import type { ElementSceneStore } from "../scene-store";
import type { SelectionFrameSession } from "../../../../editor/selection/public";
import type { SvgSceneRenderer } from "../../../../rendering/scene/index";

export interface ActiveEditorPointerOptions {
  readonly coalesced: CoalescedPointerInput;
  readonly cursor: ActiveToolCursorController;
  readonly capturePointer: (pointerId: number) => void;
  readonly beginHandlePointer: (pointerType: PointerSample["pointerType"]) => void;
  readonly dispatch: (action: InputAction) => void;
  readonly getInput: () => InputState;
  readonly finishHandlePointer: () => void;
  readonly handles: ActiveEditorHandleInteraction;
  readonly interruptForInput: () => void;
  readonly isEnabled: () => boolean;
  readonly menus: ActiveEditorMenuController;
  readonly navigation: ActiveEditorNavigation;
  readonly ownerWindow: Window;
  readonly renderer: SvgSceneRenderer;
  readonly releasePointer: (pointerId: number) => void;
  readonly sceneStore: ElementSceneStore;
  readonly selection: () => ReadonlySet<string>;
  readonly selectionFrames?: SelectionFrameSession;
  readonly setLastPointer: (page: PointerSample, screen: PointerSample) => void;
  readonly setSnappingInverted?: (pointerId: number, inverted: boolean | null) => void;
}

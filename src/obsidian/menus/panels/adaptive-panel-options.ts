import type { AdaptivePanelContentLifecycle } from "./panel-page";
import type { ExternalPanelFocusTarget } from "./phone-sheet-focus";
import type { FocusTargetPort } from "../menu-ports";
import type { Keymap } from "obsidian";
import type { Localization } from "../../../domain/localization";
import type { PhoneSheetHostPort } from "./phone-sheet-host";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export type AdaptivePanelCloseMode = "animated" | "handoff" | "immediate";
type AdaptivePanelKind = "background" | "style" | "dialog" | "menu";

export interface AdaptivePanelOptions {
  readonly localization?: Localization | undefined;
  readonly workScheduler: WorkScheduler;
  readonly anchor: HTMLElement;
  readonly motionAnchor?: HTMLElement;
  readonly dismissOnAnchorPointer?: boolean;
  readonly phoneHost?: PhoneSheetHostPort;
  readonly createPhoneSheetHost?: () => PhoneSheetHostPort;
  readonly canvasInputSurface: FocusTargetPort;
  readonly createContent: (lifecycle: AdaptivePanelContentLifecycle) => DocumentFragment;
  readonly contentScroll?: HTMLElement;
  readonly keymap?: Pick<Keymap, "popScope" | "pushScope">;
  readonly durationMs?: number;
  readonly entryDurationMs?: number;
  readonly initialFocus?: HTMLElement;
  readonly externalFocusTarget?: ExternalPanelFocusTarget;
  readonly onOcclusionChanged?: (top: number | undefined) => void;
  readonly restoreFocus?: boolean;
  readonly onClosing?: () => void;
  readonly kind: AdaptivePanelKind;
  readonly label: string;
  readonly readLabel?: () => string;
  readonly onBack?: () => void;
  readonly onClosed: () => void;
  readonly ownerDocument: Document;
  readonly ownerWindow: Window;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
}

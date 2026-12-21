import type {
  HoldToShapeSettingsV1,
  InkbookDeviceSettingsV2,
  InkbookSettingsV4,
  SnappingSettingsV1,
  StartupToolV1,
  ToolDefaultsV1,
} from "../../../domain/settings/types";
import type { ActiveEditorHistory } from "../active-editor/history";
import type { BrowserScrollElement } from "../../scrolling/index";
import type { EditableDocumentModel } from "../document-session/vault-document-session";
import type { EditorChromeOpenings } from "./editor-chrome-openings";
import type { HostZoomScroll } from "../live-preview/live-preview-zoom-scroll";
import type { InitialPresentationEntrance } from "../presentation/presentation-entrance";
import type { InkbookColorScheme } from "../../theme/color-scheme";
import type { InkbookFeedbackCode } from "../../feedback";
import type { Keymap } from "obsidian";
import type { Localization } from "../../../domain/localization";
import type { LockedPreviewPresentation } from "../preview/locked-preview";
import type { MenuFactoryPort } from "../../menus/index";
import type { PhoneSheetHostPort } from "../../menus/panels/phone-sheet-host";
import type { PresentationScrollRangeReserve } from "../presentation/transition-scroll-stability";
import type { TextFontLibraryPort } from "../active-editor/text-preparation";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface ActiveInkbookSceneOptions extends EditorChromeOpenings, LockedPreviewPresentation {
  readonly copyTextFieldsAsText?: boolean;
  readonly textFonts?: TextFontLibraryPort | undefined;
  readonly localization?: Localization | undefined;
  readonly hostZoomScroll?: HostZoomScroll;
  readonly syncReadingScroll?: (owner: Element) => void;
  readonly workScheduler: WorkScheduler;
  readonly backgroundSpacing: () => InkbookSettingsV4["pageDefaults"]["backgroundSpacing"];
  readonly defaults: ToolDefaultsV1;
  readonly deviceSettings: InkbookDeviceSettingsV2;
  readonly menuFactory?: MenuFactoryPort;
  readonly history: ActiveEditorHistory;
  readonly createPhoneSheetHost?: () => PhoneSheetHostPort;
  readonly keymap?: Pick<Keymap, "popScope" | "pushScope">;
  readonly model: EditableDocumentModel;
  readonly onLock: () => void;
  readonly onFeedback: (code: InkbookFeedbackCode) => void;
  readonly onCopyEmbed: () => void;
  readonly onDeleteEmbed: () => void;
  readonly onFirstStrokeCommitted?: () => void;
  readonly root: HTMLElement;
  readonly initialEntrance?: InitialPresentationEntrance;
  readonly preview?: HTMLElement;
  readonly scrollRangeReserve?: PresentationScrollRangeReserve;
  readonly scheme: InkbookColorScheme;
  readonly scrollOwner?: () => BrowserScrollElement | null;
  readonly selectionHighlightsEnabled?: boolean;
  readonly snapping: SnappingSettingsV1;
  readonly holdToShape?: HoldToShapeSettingsV1;
  readonly startupTool: StartupToolV1;
}

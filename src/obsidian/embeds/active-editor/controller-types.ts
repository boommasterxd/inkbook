import type {
  HoldToShapeSettingsV1,
  InkbookDeviceSettingsV2,
  SnappingSettingsV1,
  StartupToolV1,
  ToolDefaultsV1,
} from "../../../domain/settings/types";
import type { ActiveEditorHistory } from "./history";
import type { ActiveEditorZoomLayoutUpdate } from "./navigation/navigation";
import type { BackgroundSpacingDefaults } from "./controller-helpers";
import type { BrowserScrollElement } from "../../scrolling/index";
import type { EditableDocumentModel } from "../document-session/vault-document-session";
import type { EditorChromeOpenings } from "../active-scene/editor-chrome-openings";
import type { ElementSceneStore } from "./scene-store";
import type { InkbookFeedbackCode } from "../../feedback";
import type { Keymap } from "obsidian";
import type { Localization } from "../../../domain/localization";
import type { MenuFactoryPort } from "../../menus/index";
import type { NavigationCursorLayout } from "./navigation/navigation-layout";
import type { PageV1 } from "../../../domain/schema/public";
import type { PhoneSheetHostPort } from "../../menus/panels/phone-sheet-host";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import type { TextFontLibraryPort } from "./text-preparation";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface ActiveEditorControllerOptions extends EditorChromeOpenings {
  readonly copyTextFieldsAsText?: boolean;
  readonly textFonts?: TextFontLibraryPort;
  readonly localization?: Localization | undefined;
  readonly container: HTMLElement;
  readonly applyZoomLayout: (update: ActiveEditorZoomLayoutUpdate) => number | void;
  readonly onNavigationLayout?: (layout: NavigationCursorLayout) => void;
  readonly reconcileTextLayout?: (callback: () => void) => void;
  readonly backgroundSpacing: () => BackgroundSpacingDefaults;
  readonly defaults: ToolDefaultsV1;
  readonly deviceSettings: InkbookDeviceSettingsV2;
  readonly interruptLayoutForInput: () => void;
  readonly createPhoneSheetHost?: () => PhoneSheetHostPort;
  readonly keymap?: Pick<Keymap, "popScope" | "pushScope">;
  readonly history: ActiveEditorHistory;
  readonly menuFactory: MenuFactoryPort;
  readonly model: EditableDocumentModel;
  readonly onLock: () => void;
  readonly onFeedback: (code: InkbookFeedbackCode) => void;
  readonly onCopyEmbed: () => void;
  readonly onDeleteEmbed: () => void;
  readonly onPageChanged: () => void;
  readonly onPagePreviewFinish: (committed: boolean) => void;
  readonly onPagePreview: (page: PageV1) => void;
  readonly onStateChanged: () => void;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly renderer: SvgSceneRenderer;
  readonly workScheduler: WorkScheduler;
  readonly sceneStore: ElementSceneStore;
  readonly selectionMoveLayout: {
    begin(): void;
    currentHeight?(): number | undefined;
    finish(committed: boolean, previewMaximumBottom?: number, immediate?: boolean): void;
    updateBottom(maximumBottom: number, immediate?: boolean, sourceExtent?: boolean): void;
  };
  readonly scrollOwner: BrowserScrollElement;
  readonly snapping: SnappingSettingsV1;
  readonly holdToShape?: HoldToShapeSettingsV1;
  readonly startupTool: StartupToolV1;
}

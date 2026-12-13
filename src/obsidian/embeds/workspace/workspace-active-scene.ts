import type { InkbookDeviceSettingsV2, InkbookSettingsV4 } from "../../../domain/settings/types";
import {
  type PresentationAttachment,
  presentationPreviewOptions,
} from "../presentation/presentation-port";
import { copyWorkspaceEmbed, deleteWorkspaceEmbed } from "./workspace-embed-actions";
import type { ActiveDocumentEditorContext } from "../document-session/vault-document-session";
import { ActiveInkbookScene } from "../active-scene/active-scene";
import type { InkbookFeedbackCode } from "../../feedback";
import type { Keymap } from "obsidian";

import type { Localization } from "../../../domain/localization";
import type { ObsidianEmbedActions } from "../../commands";
import type { OnboardingPreferencePort } from "../../settings/onboarding-preference";
import type { PhoneSheetHostPort } from "../../menus/panels/phone-sheet-host";
import type { PhoneSheetNavigation } from "../../menus/panels/panel-page";
import type { TextFontLibraryPort } from "../active-editor/text-preparation";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface WorkspaceRuntimeSettings {
  readonly device: InkbookDeviceSettingsV2;
  readonly vault: InkbookSettingsV4;
}

export interface WorkspaceActiveSceneOptions {
  readonly onImportImages?: import("../active-scene/editor-chrome-openings").EditorChromeOpenings["onImportImages"];
  readonly onCropImage?: import("../active-scene/editor-chrome-openings").EditorChromeOpenings["onCropImage"];
  readonly textFonts?: TextFontLibraryPort | undefined;
  readonly localization?: Localization | undefined;
  readonly onboardingPreference?: OnboardingPreferencePort | undefined;
  readonly confirmEraseAll?: ((signal: AbortSignal) => Promise<boolean>) | undefined;
  readonly attachment: PresentationAttachment;
  readonly backgroundSpacing: () => InkbookSettingsV4["pageDefaults"]["backgroundSpacing"];
  readonly deviceSettings: InkbookDeviceSettingsV2;
  readonly editorContext: ActiveDocumentEditorContext;
  readonly embedActions: ObsidianEmbedActions;
  readonly isCurrent: (scene: ActiveInkbookScene) => boolean;
  readonly createPhoneSheetHost?: () => PhoneSheetHostPort;
  readonly keymap: Pick<Keymap, "popScope" | "pushScope"> | undefined;
  readonly markFirstStroke: () => void;
  readonly onLock: () => void;
  readonly onOpenSettings: (navigation?: PhoneSheetNavigation) => void;
  readonly onOpenFonts?: ((trigger: HTMLButtonElement) => void) | undefined;
  readonly onOpenShortcuts: (navigation?: PhoneSheetNavigation) => void;
  readonly scheme: "dark" | "light";
  readonly showFeedback: (code: InkbookFeedbackCode) => void;
  readonly workScheduler: WorkScheduler;
  readonly vaultSettings: InkbookSettingsV4;
}

export function workspaceEditorOpenings(
  openings: import("../active-scene/editor-chrome-openings").EditorChromeOpenings,
): Omit<import("../active-scene/editor-chrome-openings").EditorChromeOpenings, "confirmEraseAll"> {
  return {
    onImportImages: openings.onImportImages,
    onCropImage: openings.onCropImage,
    onOpenSettings: openings.onOpenSettings,
    onOpenFonts: openings.onOpenFonts,
    onOpenShortcuts: openings.onOpenShortcuts,
    onboardingPreference: openings.onboardingPreference,
  };
}

export function createWorkspaceActiveScene(
  options: WorkspaceActiveSceneOptions,
): ActiveInkbookScene {
  const { attachment } = options;
  const creation: { scene?: ActiveInkbookScene } = {};
  const scene = new ActiveInkbookScene({
    localization: options.localization,
    ...(options.textFonts === undefined ? {} : { textFonts: options.textFonts }),
    backgroundSpacing: options.backgroundSpacing,
    confirmEraseAll: options.confirmEraseAll,
    defaults: options.vaultSettings.toolDefaults,
    deviceSettings: options.deviceSettings,
    history: options.editorContext.history,
    ...(options.keymap === undefined ? {} : { keymap: options.keymap }),
    ...(options.createPhoneSheetHost === undefined
      ? {}
      : { createPhoneSheetHost: options.createPhoneSheetHost }),
    model: options.editorContext.model,
    onLock: options.onLock,
    onFeedback: options.showFeedback,
    onCopyEmbed: () => {
      void copyWorkspaceEmbed(options.embedActions, attachment.embedReference, {
        show: options.showFeedback,
      });
    },
    onDeleteEmbed: () => {
      const invokingScene = creation.scene;
      if (invokingScene === undefined) {
        return;
      }
      void deleteWorkspaceEmbed({
        actions: options.embedActions,
        feedback: { show: options.showFeedback },
        isCurrent: () => options.isCurrent(invokingScene),
        reference: attachment.embedReference,
        ...(attachment.removal === undefined ? {} : { removal: attachment.removal }),
        scene: invokingScene,
      });
    },
    onFirstStrokeCommitted: options.markFirstStroke,
    ...workspaceEditorOpenings(options),
    root: attachment.root,
    scheme: options.scheme,
    scrollOwner: attachment.scrollOwner,
    workScheduler: options.workScheduler,
    selectionHighlightsEnabled: options.vaultSettings.selectionHighlightsEnabled,
    copyTextFieldsAsText: options.vaultSettings.copyTextFieldsAsText,
    snapping: options.vaultSettings.snapping,
    holdToShape: options.vaultSettings.holdToShape,
    startupTool: options.vaultSettings.startupTool,
    ...presentationPreviewOptions(attachment),
  });
  creation.scene = scene;
  return scene;
}

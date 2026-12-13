import { canvas as deCanvas } from "./locales/de/canvas";
import { editor as deEditor } from "./locales/de/editor";
import { fonts as deFonts } from "./locales/de/fonts";
import { host as deHost } from "./locales/de/host";
import { images as deImages } from "./locales/de/images";
import { importWarnings as deImportWarnings } from "./locales/de/import-warnings";
import { inkImport as deInkimport } from "./locales/de/import";
import { presentation as dePresentation } from "./locales/de/presentation";
import { settings as deSettings } from "./locales/de/settings";
import { settingsControls as deSettingsControls } from "./locales/de/settings-controls";
import { canvas as enCanvas } from "./locales/en/canvas";
import { editor as enEditor } from "./locales/en/editor";
import { fonts as enFonts } from "./locales/en/fonts";
import { host as enHost } from "./locales/en/host";
import { images as enImages } from "./locales/en/images";
import { importWarnings as enImportWarnings } from "./locales/en/import-warnings";
import { inkImport as enInkimport } from "./locales/en/import";
import { presentation as enPresentation } from "./locales/en/presentation";
import { settings as enSettings } from "./locales/en/settings";
import { settingsControls as enSettingsControls } from "./locales/en/settings-controls";

export const english = {
  ...enImages,
  ...enFonts,
  ...enSettings,
  ...enImportWarnings,
  ...enSettingsControls,
  ...enPresentation,
  ...enEditor,
  ...enInkimport,
  ...enHost,
  ...enCanvas,
} as const;
export type MessageKey = keyof typeof english;
export type MessageCatalog = Readonly<Record<MessageKey, string>>;
export const german: MessageCatalog = {
  ...deImages,
  ...deFonts,
  ...deSettings,
  ...deImportWarnings,
  ...deSettingsControls,
  ...dePresentation,
  ...deEditor,
  ...deInkimport,
  ...deHost,
  ...deCanvas,
};

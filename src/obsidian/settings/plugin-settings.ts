import { type Plugin, TFolder, normalizePath } from "obsidian";
import { FRAME_WORK_SHARE } from "../../domain/scheduling/work-scheduler";
import { FontLibraryAccess } from "./fonts/font-library-access";
import { InkImportAccess } from "./import/import-access";
import { InkbookSettingTab } from "./setting-tab";
import type { InkbookSettingsStore } from "./storage";
import { ObsidianInkImportService } from "../import/service";
import { ObsidianVaultFolderAdapter } from "../vault";
import type { ObsidianWorkspaceRuntime } from "../embeds";
import { createInkImportConverter } from "../import/convert";
import { createObsidianInkImportPorts } from "../import/adapter";
import { createPluginFontLibrary } from "../fonts/plugin-font-library";

export function addPluginSettingsTab(
  plugin: Plugin,
  settings: InkbookSettingsStore,
  getRuntime: () => ObsidianWorkspaceRuntime | undefined,
  signal: AbortSignal,
): InkbookSettingTab {
  const workScheduler = (ownerWindow: Window | null) => {
    const runtime = getRuntime();
    if (runtime === undefined) {
      throw new Error("Settings require an active workspace runtime.");
    }
    return runtime.refreshRateProfiles.workScheduler(ownerWindow);
  };
  const createService = (ownerWindow: Window): ObsidianInkImportService => {
    const scheduler = workScheduler(ownerWindow);
    const createId = () => ownerWindow.crypto.randomUUID();
    const ports = createObsidianInkImportPorts({
      app: plugin.app,
      workScheduler: scheduler,
      createRunId: createId,
      convert: createInkImportConverter({
        ownerWindow,
        workScheduler: scheduler,
        createId,
        timestamp: () => Date.now(),
        frameIntervalMilliseconds: () => scheduler.budgetMs() / FRAME_WORK_SHARE,
        subscribeSchedulingProfile: (listener) =>
          getRuntime()?.refreshRateProfiles.subscribe(listener) ?? (() => undefined),
      }),
    });
    return new ObsidianInkImportService(ports);
  };
  const fontLibrary = createPluginFontLibrary(plugin, settings, () =>
    workScheduler(plugin.app.workspace.containerEl.ownerDocument.defaultView),
  );
  const inkImport = new InkImportAccess({
    localization: settings.localization,
    app: plugin.app,
    createService,
    workScheduler,
    readMotion: () => settings.getDeviceSettings().motion,
    observeMotion: (listener) => settings.subscribeDeviceSettings(listener),
    signal,
  });
  const fonts = new FontLibraryAccess({
    app: plugin.app,
    settings,
    library: fontLibrary.library,
    signal,
    workScheduler,
    onChanged: () => tab.update(),
  });
  plugin.register(() => fonts.dispose());
  const tab = new InkbookSettingTab(
    plugin.app,
    plugin,
    settings,
    new ObsidianVaultFolderAdapter(plugin.app.vault, TFolder, normalizePath),
    () =>
      getRuntime()?.refreshRateProfiles.status(
        plugin.app.workspace.containerEl.ownerDocument.defaultView,
      ),
    {
      lifetime: signal,
      workScheduler,
      inkImport,
      fontLibrary,
      openFontManager: fonts.open,
    },
  );
  plugin.addSettingTab(tab);
  return tab;
}

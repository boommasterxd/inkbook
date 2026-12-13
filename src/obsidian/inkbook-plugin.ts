import {
  type CompletedEmptyLineInsertion,
  type InkbookInsertionCommand,
  InsertionContextMenuController,
  PenTapInsertionController,
  createObsidianEmbedActions,
  createObsidianEmbedPasteController,
  createObsidianInsertionController,
  registerInkbookCommands,
} from "./commands";
import { type Editor, type MarkdownFileInfo, MarkdownView, Plugin, getLanguage } from "obsidian";
import type { InkbookFeedbackCode, InkbookFeedbackManager } from "./feedback";
import { type InkbookSettingsModalController, InkbookSettingsStore } from "./settings";
import {
  ObsidianWorkspaceRuntime,
  PresentationLifecycleRegistry,
  createLivePreviewExtension,
  createReadingViewPostProcessor,
} from "./embeds";
import { createPluginInterface, registerInsertionExtensions } from "./plugin-interface";
import {
  registerDocumentStatusBar,
  resolveDocumentStatusPane,
} from "./runtime/document-status-bar-binding";
import type { ColorSchemeBroadcaster } from "./theme/color-scheme";
import { OnboardingPreference } from "./settings/onboarding-preference";

import { ReadingMarkdownIndex } from "./embeds/reading-markdown-index";
import type { TextFontLibraryPort } from "./embeds/active-editor/text-preparation";

import { confirmInkbookAction } from "./dialogs/action-dialog";
import { createEmbedIntegration } from "./plugin-embed-integration";
import { createImageDialogOpenings } from "./images/image-dialog-openings";
import { createPhoneSheetHost } from "./menus/panels/phone-sheet-host";
import { registerInkbookIcons } from "./icons/inkbook-icons";
import { registerVaultLifecycle } from "./runtime/vault-lifecycle";
import { showHeadlessRecoveryNotice } from "./embeds/workspace/recovery-notice";

export async function activateInkbookPlugin(
  plugin: Plugin,
  isActive: () => boolean = () => true,
): Promise<(() => void) | undefined> {
  const settings = await loadSettings(plugin);
  if (!isActive()) {
    return undefined;
  }
  const unregisterIcons = registerInkbookIcons();
  const lifetime = new AbortController();
  const activation: { runtime?: ObsidianWorkspaceRuntime } = {};
  const workScheduler = schedulerFromRuntime(() => activation.runtime);
  const { settingTab, settingsModal, scheme, feedback } = createPluginInterface(
    plugin,
    settings,
    () => activation.runtime,
    lifetime.signal,
  );
  let layoutReady = false;
  const embedActions = createPluginEmbedActions(plugin, settings, workScheduler);
  plugin.register(() => embedActions.dispose());
  const ui = { settingsModal, settingTab };
  const runtime = createRuntime(plugin, settings, scheme, embedActions, feedback, ui);
  activation.runtime = runtime;
  const disposeStatus = registerDocumentStatusBar(plugin, runtime, settings, settings.localization);
  const validationScheduling = documentOutputScheduling(runtime, workScheduler);
  plugin.register(runtime.refreshRateProfiles.subscribe(() => settingTab.update()));
  registerSettingsSubscriptions(plugin, settings, runtime);
  const insertionControllers = registerInsertionControls(
    plugin,
    settings,
    runtime,
    feedback,
    validationScheduling,
    () => layoutReady,
  );
  const lifecycle = new PresentationLifecycleRegistry();
  const integration = createEmbedIntegration(
    plugin,
    lifecycle,
    scheme,
    runtime,
    settings.localization,
  );
  const { documentRecognition, ports } = integration;
  const embedPaste = createObsidianEmbedPasteController(
    plugin.app,
    settings,
    createPlacementFeedback(plugin, feedback),
    lifetime.signal,
    documentRecognition,
    { ...validationScheduling, localization: settings.localization },
  );
  const readingMarkdownIndex = new ReadingMarkdownIndex();
  plugin.registerMarkdownPostProcessor(createReadingViewPostProcessor(ports, readingMarkdownIndex));
  plugin.registerEditorExtension(createLivePreviewExtension(ports));
  plugin.app.workspace.onLayoutReady(() => {
    if (lifetime.signal.aborted || !isActive()) {
      return;
    }
    layoutReady = true;
    registerVaultLifecycle(plugin, runtime, documentRecognition);
    registerMarkdownHistory(plugin, runtime);
    documentRecognition.markLayoutReady();
    registerInsertionExtensions(plugin, { ...insertionControllers, embedPaste }, (code) =>
      showGlobalFeedback(plugin, feedback, code),
    );
  });
  registerWorkspaceLifecycle(plugin, runtime, scheme, lifecycle);

  return () => {
    disposeStatus();
    lifetime.abort();
    embedActions.dispose();
    lifecycle.disposeAll();
    readingMarkdownIndex.clear();
    integration.dispose();
    runtime.dispose();
    feedback.dispose();
    settingsModal.dispose();
    scheme.clear();
    unregisterIcons();
  };
}

function registerInsertionControls(
  plugin: Plugin,
  settings: InkbookSettingsStore,
  runtime: ObsidianWorkspaceRuntime,
  feedback: InkbookFeedbackManager,
  validationScheduling: ReturnType<typeof documentOutputScheduling>,
  ready: () => boolean,
) {
  const insertion = createObsidianInsertionController(
    plugin.app,
    settings,
    {
      failed: (code) => showGlobalFeedback(plugin, feedback, code),
      inserted: (completed) => showInsertionFeedback(plugin, feedback, runtime, completed),
    },
    createPlacementFeedback(plugin, feedback),
    validationScheduling,
  );
  const insertionCommand = registerInsertionCommands(
    plugin,
    runtime,
    insertion,
    ready,
    settings.localization,
  );
  const insertionMenu = registerInsertionMenu(
    plugin,
    insertionCommand,
    (editor, path, line) => ready() && insertion.canInsertAtLine(editor, path, line),
    validationScheduling.workScheduler,
  );
  const penTap = new PenTapInsertionController(
    insertion,
    () => ready() && settings.getDeviceSettings().penTapInsertion === "handwriting",
    insertionCommand,
  );
  return { insertionMenu, penTap };
}

function registerInsertionCommands(
  plugin: Plugin,
  runtime: ObsidianWorkspaceRuntime,
  insertion: ReturnType<typeof createObsidianInsertionController>,
  ready: () => boolean,
  localization: InkbookSettingsStore["localization"],
): InkbookInsertionCommand {
  return registerInkbookCommands(
    plugin,
    runtime,
    {
      canInsert: (editor, sourcePath) => ready() && insertion.canInsert(editor, sourcePath),
      request: (editor, sourcePath) => ready() && insertion.request(editor, sourcePath),
    },
    localization,
  );
}

function schedulerFromRuntime(getRuntime: () => ObsidianWorkspaceRuntime | undefined) {
  return (ownerWindow: Window | null) => {
    const runtime = getRuntime();
    if (runtime === undefined) {
      throw new Error("Workspace runtime is unavailable.");
    }
    return runtime.refreshRateProfiles.workScheduler(ownerWindow);
  };
}

function documentOutputScheduling(
  runtime: ObsidianWorkspaceRuntime,
  workScheduler: ReturnType<typeof schedulerFromRuntime>,
) {
  return {
    workScheduler,
    subscribeSchedulingProfile: (listener: () => void) =>
      runtime.refreshRateProfiles.subscribe(listener),
  };
}

function createRuntime(
  plugin: Plugin,
  settings: InkbookSettingsStore,
  scheme: ColorSchemeBroadcaster,
  embedActions: ReturnType<typeof createObsidianEmbedActions>,
  feedback: InkbookFeedbackManager,
  ui: {
    readonly settingsModal: InkbookSettingsModalController;
    readonly settingTab: {
      readonly fontLibrary?: TextFontLibraryPort | undefined;
      readonly openFontManager?: ((trigger: HTMLElement) => void) | undefined;
    };
  },
): ObsidianWorkspaceRuntime {
  const runtime: ObsidianWorkspaceRuntime = new ObsidianWorkspaceRuntime(
    plugin.app.vault,
    plugin.app.fileManager,
    scheme,
    () => ({
      device: settings.getDeviceSettings(),
      vault: settings.getVaultSettings(),
    }),
    embedActions,
    {
      localization: settings.localization,
      textFonts: ui.settingTab.fontLibrary,
      onOpenFonts: ui.settingTab.openFontManager,
      ...createImageDialogOpenings(plugin.app, settings, (ownerWindow) =>
        runtime.refreshRateProfiles.workScheduler(ownerWindow),
      ),
      resolveDocumentStatusPane: (root) => resolveDocumentStatusPane(plugin.app.workspace, root),
      confirmEraseAll: (signal) =>
        confirmInkbookAction(plugin.app, {
          localization: settings.localization,
          title: () => settings.localization.t("presentation.erase.title"),
          description: () => settings.localization.t("presentation.erase.description"),
          confirmLabel: () => settings.localization.t("presentation.erase.confirm"),
          readMotion: () => settings.getDeviceSettings().motion,
          observeMotion: (listener) => settings.subscribeDeviceSettings(listener),
          workScheduler: (ownerWindow) => runtime.refreshRateProfiles.workScheduler(ownerWindow),
          destructive: true,
          signal,
        }),
      deviceStorage: {
        loadLocalStorage: (key) => {
          const stored: unknown = plugin.app.loadLocalStorage(key);
          return stored;
        },
        saveLocalStorage: (key, data) => plugin.app.saveLocalStorage(key, data),
      },
      fallbackOwnerWindow: () =>
        plugin.app.workspace.containerEl.ownerDocument.defaultView ?? undefined,
      keymap: plugin.app.keymap,
      createPhoneSheetHost: () => createPhoneSheetHost(plugin.app),
      manager: feedback,
      openRecovery: (actions) =>
        showHeadlessRecoveryNotice(
          plugin.app,
          actions,
          () => settings.getDeviceSettings().motion,
          settings.localization,
          (ownerWindow) => runtime.refreshRateProfiles.workScheduler(ownerWindow),
        ),
      onOpenSettings: (navigation) => ui.settingsModal.open("settings", navigation),
      onOpenShortcuts: (navigation) => ui.settingsModal.open("shortcuts", navigation),
      onboardingPreference: new OnboardingPreference(settings),
    },
  );
  return runtime;
}

function registerSettingsSubscriptions(
  plugin: Plugin,
  settings: InkbookSettingsStore,
  runtime: ObsidianWorkspaceRuntime,
): void {
  plugin.register(settings.subscribeDeviceSettings((value) => runtime.updateDeviceSettings(value)));
  plugin.register(settings.subscribeVaultSettings((value) => runtime.updateVaultSettings(value)));
}

async function loadSettings(plugin: Plugin): Promise<InkbookSettingsStore> {
  const settings = new InkbookSettingsStore(
    {
      loadData: () => plugin.loadData(),
      saveData: (data) => plugin.saveData(data),
    },
    {
      loadLocalStorage: (key) => {
        const stored: unknown = plugin.app.loadLocalStorage(key);
        return stored;
      },
      saveLocalStorage: (key, data) => plugin.app.saveLocalStorage(key, data),
    },
  );
  await settings.load();
  settings.localization.setLanguage(settings.getDeviceSettings().language, getLanguage());
  return settings;
}

function registerMarkdownHistory(plugin: Plugin, runtime: ObsidianWorkspaceRuntime): void {
  plugin.registerEvent(
    plugin.app.workspace.on("editor-change", (editor, info) => {
      const pane = resolveEditorPane(editor, info);
      const sourcePath = info.file?.path;
      if (pane !== undefined && sourcePath !== undefined) {
        runtime.handleMarkdownEditorChange(sourcePath, pane, editor.hasFocus());
      }
    }),
  );
}

function showInsertionFeedback(
  plugin: Plugin,
  feedback: InkbookFeedbackManager,
  runtime: ObsidianWorkspaceRuntime,
  insertion: CompletedEmptyLineInsertion,
): void {
  const ownerWindow = feedbackOwnerWindow(plugin);
  const undoHint: { release?: () => void } = {};
  const inserted = feedback.showInWindow(ownerWindow, {
    actions: [
      {
        id: "undo-insertion",
        run: async () => {
          const removed = await insertion.undo();
          if (removed) {
            runtime.abortAutoActivation(insertion.filePath);
          }
          return removed;
        },
      },
    ],
    code: "handwriting-inserted",
    onClosed: () => undoHint.release?.(),
    timeoutMs: 5_000,
  });
  undoHint.release = runtime.queueAutoActivation(
    insertion.filePath,
    ownerWindow,
    (retry) => {
      feedback.showInWindow(ownerWindow, {
        actions: [
          { id: "retry-open", run: retry },
          { id: "dismiss", run: () => undefined },
        ],
        code: "editor-activation-delayed",
      });
    },
    () => inserted.close(),
  );
}

function showGlobalFeedback(
  plugin: Plugin,
  feedback: InkbookFeedbackManager,
  code: InkbookFeedbackCode,
): void {
  feedback.showInWindow(feedbackOwnerWindow(plugin), { code });
}

function feedbackOwnerWindow(plugin: Plugin): Window {
  const view = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.containerEl;
  const fallback = plugin.app.workspace.containerEl;
  const ownerWindow = (view ?? fallback).ownerDocument.defaultView;
  if (ownerWindow === null) {
    throw new Error("Inkbook feedback requires an owning window.");
  }
  return ownerWindow;
}

function createPlacementFeedback(plugin: Plugin, feedback: InkbookFeedbackManager) {
  return { show: () => showGlobalFeedback(plugin, feedback, "placement-folder-fallback") };
}

function resolveEditorPane(
  editor: Editor,
  info: MarkdownView | MarkdownFileInfo,
): HTMLElement | undefined {
  return info instanceof MarkdownView && info.editor === editor ? info.containerEl : undefined;
}

function registerInsertionMenu(
  plugin: Plugin,
  insertionCommand: InkbookInsertionCommand,
  canInsert: (editor: Editor, path: string, line: number) => boolean,
  workScheduler: (
    ownerWindow: Window | null,
  ) => ReturnType<ObsidianWorkspaceRuntime["refreshRateProfiles"]["workScheduler"]>,
): InsertionContextMenuController {
  const controller = new InsertionContextMenuController(insertionCommand, canInsert, workScheduler);
  plugin.register(() => controller.clear());
  plugin.registerEvent(
    plugin.app.workspace.on("editor-menu", (menu, editor, context) => {
      controller.addItem(menu, editor, context);
    }),
  );
  return controller;
}

function registerWorkspaceLifecycle(
  plugin: Plugin,
  runtime: ObsidianWorkspaceRuntime,
  scheme: ColorSchemeBroadcaster,
  lifecycle: PresentationLifecycleRegistry,
): void {
  plugin.registerEvent(
    plugin.app.workspace.on("layout-change", () => lifecycle.refreshOwnerDocuments()),
  );
  plugin.registerEvent(
    plugin.app.workspace.on("quit", (tasks) => {
      if (runtime.hasUnsavedChanges()) {
        tasks.add(() => runtime.prepareForQuit());
      }
    }),
  );
  plugin.registerEvent(
    plugin.app.workspace.on("css-change", () => {
      scheme.refresh();
    }),
  );
}

function observeMetadataReadiness(plugin: Plugin): () => boolean {
  let resolved = false;
  plugin.registerEvent(
    plugin.app.metadataCache.on("changed", () => {
      resolved = false;
    }),
  );
  plugin.registerEvent(
    plugin.app.metadataCache.on("resolved", () => {
      resolved = true;
    }),
  );
  return () => resolved;
}

function createPluginEmbedActions(
  plugin: Plugin,
  settings: InkbookSettingsStore,
  workScheduler: Parameters<typeof createObsidianEmbedActions>[3],
): ReturnType<typeof createObsidianEmbedActions> {
  return createObsidianEmbedActions(
    plugin.app,
    observeMetadataReadiness(plugin),
    () => settings.getDeviceSettings().motion,
    workScheduler,
    (listener) => settings.subscribeDeviceSettings(listener),
    settings.localization,
  );
}

import {
  type MarkdownRenderChild,
  MarkdownRenderer,
  MarkdownView,
  type Plugin,
  type Workspace,
} from "obsidian";
import {
  ObsidianInkbookDocumentRecognition,
  type ObsidianWorkspaceRuntime,
  type PresentationLifecycleRegistry,
  createObsidianDocumentResolver,
} from "./embeds";
import type { ColorSchemeBroadcaster } from "./theme/color-scheme";
import { ExportGeometryCache } from "./embeds/export/export-geometry-cache";
import type { InkbookSettingsStore } from "./settings";
import { NativePdfOptionsGateway } from "./embeds/export/native-pdf-options";
import { readMarkdownExportSource } from "./embeds/export/markdown-export-source";

function syncReadingScroll(workspace: Workspace, owner: Element, sourcePath: string): void {
  for (const { view } of workspace.getLeavesOfType("markdown")) {
    if (
      view instanceof MarkdownView &&
      view.file?.path === sourcePath &&
      view.getMode() === "preview" &&
      view.previewMode.containerEl.contains(owner)
    ) {
      // Reapply the current logical position before the native jump. Otherwise
      // the old section height can make Reading view detach the drawing iframe.
      const position = view.previewMode.getScroll();
      if (Number.isFinite(position)) {
        view.previewMode.applyScroll(position);
      }
      return;
    }
  }
}

export function createEmbedIntegration(
  plugin: Plugin,
  lifecycle: PresentationLifecycleRegistry,
  scheme: ColorSchemeBroadcaster,
  runtime: ObsidianWorkspaceRuntime,
  localization: InkbookSettingsStore["localization"],
) {
  const exportGeometryCache = new ExportGeometryCache();
  const nativePdfOptions = new NativePdfOptionsGateway(plugin.app);
  const documentRecognition = new ObsidianInkbookDocumentRecognition(plugin.app.vault, {
    deferUntilLayoutReady: true,
    workScheduler: (ownerWindow) => runtime.refreshRateProfiles.workScheduler(ownerWindow),
  });
  runtime.setSafeStaticProofProvider((documentId) =>
    documentRecognition.safeStaticProof(documentId),
  );
  runtime.setConfirmedOutputReceiver((documentId, output) => {
    if (output !== undefined) {
      documentRecognition.acceptConfirmedOutput(
        documentId,
        output.content,
        output.outputHash,
        output.signature,
      );
    }
  });
  return {
    dispose: () => {
      exportGeometryCache.dispose();
      nativePdfOptions.dispose();
      documentRecognition.dispose();
    },
    documentRecognition,
    ports: {
      localization,
      syncReadingScroll: (owner: Element, sourcePath: string) =>
        syncReadingScroll(plugin.app.workspace, owner, sourcePath),
      bindNativePdfOptions: (root: HTMLElement, sourcePath: string) =>
        nativePdfOptions.bind(root, sourcePath),
      exportGeometryCache,
      acquireSchedulingProfile: (owner: MarkdownRenderChild) => {
        const document = owner.containerEl.ownerDocument;
        const key = `inkbook-export-${crypto.randomUUID()}`;
        runtime.refreshRateProfiles.acquire(key, document.defaultView, document);
        let released = false;
        const release = () => {
          if (released) {
            return;
          }
          released = true;
          runtime.refreshRateProfiles.release(key);
        };
        owner.register(release);
        return release;
      },
      renderExportLabel: (label: string, target: HTMLElement, owner: MarkdownRenderChild) =>
        MarkdownRenderer.render(plugin.app, label, target, "", owner),
      readMarkdownSource: (sourcePath: string) => readMarkdownExportSource(plugin.app, sourcePath),
      prepareStaticExport: (documentId: string) => runtime.prepareStaticExport(documentId),
      documents: documentRecognition,
      workScheduler: (ownerWindow: Window | null) =>
        runtime.refreshRateProfiles.workScheduler(ownerWindow),
      subscribeSchedulingProfile: (listener: () => void) =>
        runtime.refreshRateProfiles.subscribe(listener),
      lifecycle,
      resolveDocument: createObsidianDocumentResolver(plugin.app),
      scheme,
      sessions: runtime,
    },
  };
}

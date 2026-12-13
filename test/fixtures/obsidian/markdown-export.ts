import type { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import { ColorSchemeBroadcaster } from "../../../src/obsidian/theme/color-scheme";
import type { EmbedIntegrationPorts } from "../../../src/obsidian/embeds/presentation/presentation-port";
import { type LoadedPreviewSvg } from "../../../src/obsidian/embeds/preview/safe-preview-svg";
import { PresentationLifecycleRegistry } from "../../../src/obsidian/embeds/presentation/presentation-lifecycle-registry";
import { createReadingViewPostProcessor } from "../../../src/obsidian/embeds/reading-view";
import { immediateWorkScheduler } from "./immediate-work-scheduler";
import { vi } from "vitest";

/** A recognized document boundary fixture, including ink below the initial viewport. */
export function exportDescriptor(
  paths = '<path d="M10 5000L30 5020" stroke="#102030FF"/>',
): LoadedPreviewSvg {
  return {
    aspectRatio: 0.4,
    contentIdentity: { outputHash: "a".repeat(64), revision: 7 },
    safeSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2048.6 5200"><metadata></metadata><g>${paths}</g></svg>`,
  };
}

/** Models the sectionless full-note HTML supplied by Obsidian's Markdown renderer. */
export function createMarkdownExportFixture(
  source: string,
  html: string,
  descriptor = exportDescriptor(),
) {
  const rendered = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const container = rendered.body.firstElementChild;
  if (!(container instanceof HTMLElement)) {
    throw new Error("Missing Markdown renderer fixture.");
  }
  const root = document.importNode(container, true);
  const children: MarkdownRenderChild[] = [];
  const recognize = vi.fn<EmbedIntegrationPorts["documents"]["recognize"]>(async () => descriptor);
  const readMarkdownSource = vi.fn(async () => source as string | undefined);
  const prepareStaticExport = vi.fn<NonNullable<EmbedIntegrationPorts["prepareStaticExport"]>>(
    async () => {},
  );
  const sessions = { activate: vi.fn(), detach: vi.fn(), mount: vi.fn() };
  const cached = vi.fn(() => false as const);
  const subscribe = vi.fn(() => () => undefined);
  const resolveDocument = vi.fn((linkpath: string, sourcePath: string) => {
    if (!linkpath.endsWith(".svg")) {
      return undefined;
    }
    let documentId;
    if (linkpath.startsWith("../")) {
      documentId = linkpath.slice(3);
    } else {
      if (linkpath.startsWith("./")) {
        documentId = `${sourcePath.slice(0, sourcePath.lastIndexOf("/"))}/${linkpath.slice(2)}`;
      } else {
        documentId = linkpath;
      }
    }
    return { documentId, resourceUrl: `app://vault/${documentId}` };
  });
  const ports: EmbedIntegrationPorts = {
    documents: {
      cached,
      recognize,
      subscribe,
    },
    lifecycle: new PresentationLifecycleRegistry(),
    prepareStaticExport,
    readMarkdownSource,
    resolveDocument,
    scheme: new ColorSchemeBroadcaster({ getColorScheme: () => "dark" }),
    sessions,
    workScheduler: () => immediateWorkScheduler(),
  };
  const context: MarkdownPostProcessorContext = {
    docId: "export-fixture",
    sourcePath: "notes/note.md",
    frontmatter: null,
    getSectionInfo: () => null,
    addChild: (child) => {
      children.push(child);
      child.load();
    },
  };
  return {
    root,
    cached,
    subscribe,
    ports,
    context,
    children,
    recognize,
    readMarkdownSource,
    prepareStaticExport,
    resolveDocument,
    sessions,
    unload: () => {
      for (const child of children) {
        child.unload();
      }
    },
  };
}

/** Exercises the current-file export boundary independently of stale preview recognition. */
export function startCurrentMarkdownExport(
  fixture: ReturnType<typeof createMarkdownExportFixture>,
  descriptor: LoadedPreviewSvg,
) {
  const recognizeCurrent = vi.fn<
    NonNullable<EmbedIntegrationPorts["documents"]["recognizeCurrent"]>
  >(async () => descriptor);
  const pending = createReadingViewPostProcessor({
    ...fixture.ports,
    documents: { ...fixture.ports.documents, recognizeCurrent },
  })(fixture.root, fixture.context);
  return { recognizeCurrent, pending };
}

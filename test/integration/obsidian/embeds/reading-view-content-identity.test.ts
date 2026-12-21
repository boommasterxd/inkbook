// @vitest-environment happy-dom

import type {
  EmbedIntegrationPorts,
  PresentationAttachment,
} from "../../../../src/obsidian/embeds/presentation/presentation-port";

import type { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorSchemeBroadcaster } from "../../../../src/obsidian/theme/color-scheme";
import type { InkbookDocumentRecognitionPort } from "../../../../src/obsidian/embeds/preview/document-recognition";
import { PresentationLifecycleRegistry } from "../../../../src/obsidian/embeds/presentation/presentation-lifecycle-registry";
import { createReadingViewPostProcessor } from "../../../../src/obsidian/embeds/reading-view";
import { installObsidianDomHelpers } from "../../../adapters/obsidian/dom";
import { nativeFrameWorkScheduler } from "../../../fixtures/obsidian/immediate-work-scheduler";

beforeEach(installObsidianDomHelpers);
afterEach(() => document.body.replaceChildren());

const SAFE_PREVIEW_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><metadata></metadata></svg>';
const FIRST_PREVIEW = {
  aspectRatio: 12,
  contentIdentity: { outputHash: "a".repeat(64), revision: 1 },
  safeSvg: SAFE_PREVIEW_SVG,
};
const SECOND_PREVIEW = {
  aspectRatio: 4,
  contentIdentity: { outputHash: "b".repeat(64), revision: 2 },
  safeSvg: SAFE_PREVIEW_SVG,
};

describe("Reading-view native recognition", () => {
  it("withholds the original image until classification and restores it on fallback and unload", async () => {
    const harness = pendingReadingView("![Drawing](drawings/ink.svg)");
    expect(Array.from(harness.root.children)).toEqual([harness.original]);
    expect(harness.root.hidden).toBe(true);
    expect(harness.attachments).toHaveLength(0);
    harness.resolve(false);
    await harness.settled();
    expect(harness.root.hidden).toBe(false);
    expect(harness.recognize).toHaveBeenCalled();
    expect(Array.from(harness.root.children)).toEqual([harness.original]);
    harness.update(FIRST_PREVIEW);
    await vi.waitFor(() => expect(harness.attachments).toHaveLength(1));
    expect(harness.root.children).not.toContain(harness.original);
    harness.update(false);
    await vi.waitFor(() => expect(Array.from(harness.root.children)).toEqual([harness.original]));
    harness.update(SECOND_PREVIEW);
    await vi.waitFor(() => expect(harness.attachments).toHaveLength(2));
    harness.ports.lifecycle.disposeAll();
    expect(Array.from(harness.root.children)).toEqual([harness.original]);
    expect(harness.recognitionListeners.size).toBe(0);
  });
});

describe("Reading-view pending recognition", () => {
  it("rejects a stale asynchronous recognition before mounting", async () => {
    let resolveRecognition!: (value: typeof FIRST_PREVIEW) => void;
    const cache: { current?: typeof FIRST_PREVIEW } = {};
    const recognition = new Promise<typeof FIRST_PREVIEW>((resolve) => {
      resolveRecognition = resolve;
    });
    const documents: InkbookDocumentRecognitionPort = {
      cached: () => cache.current,
      recognize: () => recognition,
      subscribe: () => () => undefined,
    };
    const root = document.body.appendChild(document.createElement("p"));
    const original = nativeImage(root);
    const addChild = vi.fn((child: { load(): void }) => child.load());
    const ports = createPorts(documents, []);
    void createReadingViewPostProcessor(ports)(root, readingContext(addChild));

    cache.current = SECOND_PREVIEW;
    resolveRecognition(FIRST_PREVIEW);
    await recognition;
    await Promise.resolve();
    await Promise.resolve();

    expect(addChild).toHaveBeenCalledTimes(1);
    expect(root.hidden).toBe(false);
    expect(Array.from(root.children)).toEqual([original]);
    ports.lifecycle.disposeAll();
  });
});

function createPorts(
  documents: InkbookDocumentRecognitionPort,
  attachments: PresentationAttachment[],
): EmbedIntegrationPorts {
  return {
    documents,
    lifecycle: new PresentationLifecycleRegistry(),
    resolveDocument: () => ({
      documentId: "drawings/ink.svg",
      resourceUrl: "app://vault/drawings/ink.svg",
    }),
    scheme: new ColorSchemeBroadcaster({ getColorScheme: () => "light" }),
    sessions: {
      activate: () => undefined,
      detach: () => undefined,
      mount: (attachment) => attachments.push(attachment),
    },
    workScheduler: nativeFrameWorkScheduler,
  };
}

function readingContext(
  addChild: (child: MarkdownRenderChild) => void,
  getSectionInfo: MarkdownPostProcessorContext["getSectionInfo"] = () => ({
    lineEnd: 0,
    lineStart: 0,
    text: "![[drawings/ink.svg]]",
  }),
): MarkdownPostProcessorContext {
  return {
    docId: "reading-view-fixture",
    frontmatter: null,
    sourcePath: "notes/note.md",
    getSectionInfo,
    addChild,
  };
}

function pendingReadingView(markdown = "![[drawings/ink.svg]]") {
  type Result = typeof FIRST_PREVIEW | false;
  let cached: Result | undefined;
  let resolvePromise!: (result: Result) => void;
  let reject!: (error: Error) => void;
  const recognition = new Promise<Result>((resolve, rejectPromise) => {
    resolvePromise = resolve;
    reject = rejectPromise;
  });
  const recognize = vi.fn(() => (cached === undefined ? recognition : Promise.resolve(cached)));
  const recognitionListeners = new Set<(documentId: string) => void>();
  const attachments: PresentationAttachment[] = [];
  const ports = createPorts(
    {
      cached: () => cached,
      recognize,
      subscribe: (listener) => {
        recognitionListeners.add(listener);
        return () => recognitionListeners.delete(listener);
      },
    },
    attachments,
  );
  const root = document.body.appendChild(document.createElement("p"));
  const original = nativeImage(root, markdown);
  const children: { load(): void; unload(): void }[] = [];
  let line = 0;
  const context = readingContext(
    (child) => {
      children.push(child);
      child.load();
    },
    () => ({ lineStart: line, lineEnd: line, text: markdown }),
  );
  void createReadingViewPostProcessor(ports)(root, context);
  return {
    attachments,
    children,
    original,
    ports,
    recognize,
    recognitionListeners,
    settled: async () => {
      await recognition.catch(() => undefined);
      await Promise.resolve();
      await Promise.resolve();
    },
    update: (value: Result) => {
      cached = value;
      for (const listener of recognitionListeners) {
        listener("drawings/ink.svg");
      }
    },
    reject,
    root,
    changeSource: () => {
      context.sourcePath = "notes/other.md";
    },
    changeMarkdown: (text: string, nextLine = 0) => {
      markdown = text;
      line = nextLine;
    },
    resolve: (result: Result) => {
      cached = result;
      resolvePromise(result);
    },
  };
}

function nativeImage(root: HTMLElement, markdown = "![[drawings/ink.svg]]") {
  const span = root.createEl("span");
  const description = markdown.startsWith("![[") ? "drawings/ink.svg" : "Drawing";
  span.createEl("img", {
    attr: {
      src: "app://vault/drawings/ink.svg",
      alt: description,
      ...(markdown.includes("|400") ? { width: "400" } : {}),
    },
  });
  return span;
}

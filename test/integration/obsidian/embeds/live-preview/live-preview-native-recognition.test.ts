// @vitest-environment happy-dom

import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { EditorState, StateField } from "@codemirror/state";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { expect, it, vi } from "vitest";

import { ColorSchemeBroadcaster } from "../../../../../src/obsidian/theme/color-scheme";
import type { EmbedIntegrationPorts } from "../../../../../src/obsidian/embeds/presentation/presentation-port";
import { ObsidianInkbookDocumentRecognition } from "../../../../../src/obsidian/embeds/preview/document-recognition";
import { PresentationLifecycleRegistry } from "../../../../../src/obsidian/embeds/presentation/presentation-lifecycle-registry";
import { TestTFile } from "../../../../fixtures/obsidian/owned-file";
import { configureTestEditorState } from "../../../../adapters/obsidian/plugin";
import { createLivePreviewExtension } from "../../../../../src/obsidian/embeds/live-preview/live-preview";
import { createWorkerSnapshot } from "../../../../fixtures/persistence/worker-snapshot";
import { findMarkdownInkbookEmbeds } from "../../../../../src/obsidian/embeds/markdown-embed";
import { immediateWorkScheduler } from "../../../../fixtures/obsidian/immediate-work-scheduler";
import { serializeInkbookDocument } from "../../../../../src/persistence/serialization/public";

const syntax = vi.hoisted(() => ({ iterate: () => undefined }));

it("keeps unmatched image openings bounded and recognizes subsequent standalone embeds", () => {
  const attack = "![[ ".repeat(65_536) + "\n![".repeat(16_384);
  const source = `${attack}\n   ![[valid.svg|Label|200]]\r\n![Other](other.svg)\n`;
  expect(findMarkdownInkbookEmbeds(source)).toMatchObject([
    { from: source.indexOf("![[valid"), linkpath: "valid.svg", description: "Label", width: 200 },
    { from: source.indexOf("![Other]"), linkpath: "other.svg", description: "Other" },
  ]);
  expect(findMarkdownInkbookEmbeds("prefix ![[hidden.svg]]\n    ![[indented.svg]]")).toEqual([]);
});
vi.mock("@codemirror/language", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codemirror/language")>()),
  syntaxTree: () => syntax,
  syntaxTreeAvailable: () => true,
}));

class NativeImage extends WidgetType {
  override toDOM(): HTMLElement {
    return document.createElement("img");
  }
}

function previewPorts(documents: EmbedIntegrationPorts["documents"]): EmbedIntegrationPorts {
  return {
    documents,
    lifecycle: new PresentationLifecycleRegistry(),
    resolveDocument: (documentId) => ({ documentId, resourceUrl: `app://${documentId}` }),
    scheme: new ColorSchemeBroadcaster({ getColorScheme: () => "light" }),
    sessions: { activate: vi.fn(), detach: vi.fn(), mount: vi.fn() },
    workScheduler: () => immediateWorkScheduler(),
  };
}

function fixture(source: string, range: { readonly from: number; readonly to: number }) {
  configureTestEditorState({ file: { path: "note.md" }, livePreview: true });
  const recognize = vi.fn(async () => false as const);
  const cached = vi.fn(() => undefined);
  const ports = previewPorts({ cached, recognize, subscribe: () => () => undefined });
  const hostReplacement = StateField.define({
    create: () =>
      Decoration.set([
        Decoration.replace({ block: true, widget: new NativeImage() }).range(range.from, range.to),
      ]),
    update: (value) => value,
    provide: (field) => EditorView.decorations.from(field),
  });
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: source,
      extensions: [
        editorInfoField,
        editorLivePreviewField,
        hostReplacement,
        createLivePreviewExtension(ports),
      ],
    }),
  });
  return {
    cached,
    recognize,
    view,
    dispose: () => {
      view.destroy();
      parent.remove();
    },
  };
}

it("holds an unresolved native block and restores it when recognition declines the read", async () => {
  const embed = "![[new-handwriting-document.svg]]";
  const from = "Before\n\n".length;
  const h = fixture(`Before\n\n${embed}\nAfter`, { from, to: from + embed.length });
  try {
    expect(h.view.dom.querySelector("img, button")).toBeNull();
    expect(
      h.view.visibleRanges.some((range) => range.from <= from && range.to >= from + embed.length),
    ).toBe(false);
    expect(h.recognize).toHaveBeenCalledExactlyOnceWith(
      "new-handwriting-document.svg",
      h.view.dom.ownerDocument.defaultView,
    );
    await vi.waitFor(() => expect(h.view.dom.querySelector("img")).not.toBeNull());
    expect(h.recognize).toHaveBeenCalledTimes(1);
  } finally {
    h.dispose();
  }
});

it("does not decorate cached native previews inside a fence with a tab-indented marker", () => {
  configureTestEditorState({ file: { path: "note.md" }, livePreview: true });
  const visible = "![[visible.svg]]";
  const source = `\`\`\`md\n\t\`\`\`\n![[hidden.svg]]\n\`\`\`\n${visible}`;
  const ports = previewPorts({
    cached: () => ({
      aspectRatio: 1,
      safeSvg: "<svg/>",
      contentIdentity: { revision: 1, outputHash: "a" },
    }),
    recognize: async () => false,
    subscribe: () => () => undefined,
  });
  const state = EditorState.create({
    doc: source,
    extensions: [editorInfoField, editorLivePreviewField, createLivePreviewExtension(ports)],
  });
  const replacements: Array<{ readonly from: number; readonly to: number }> = [];
  const [decorations] = state.facet(EditorView.decorations);
  if (decorations === undefined || typeof decorations === "function") {
    throw new Error("Expected static live-preview decorations.");
  }
  decorations.between(0, state.doc.length, (from, to) => {
    replacements.push({ from, to });
  });
  expect(replacements).toEqual([{ from: source.indexOf(visible), to: source.length }]);
});

it("rejects a superseded preview read without disturbing the current validated revision", async () => {
  const first = serializeInkbookDocument(createWorkerSnapshot([], 1));
  const next = serializeInkbookDocument(createWorkerSnapshot([], 2));
  if (!first.ok || !next.ok) {
    throw new Error("The preview fixtures could not be serialized.");
  }
  const file = new TestTFile("drawing.svg", next.value.totalBytes);
  const cachedRead = vi
    .fn()
    .mockResolvedValueOnce(first.value.svg)
    .mockResolvedValue(next.value.svg);
  const vault = {
    getFileByPath: () => file,
    cachedRead,
    getResourcePath: () => "app://drawing.svg",
  };
  const documents = new ObsidianInkbookDocumentRecognition(vault, {
    workScheduler: () => immediateWorkScheduler(),
  });
  const firstIdentity = { revision: 1, outputHash: first.value.hash };
  const nextIdentity = { revision: 2, outputHash: next.value.hash };
  const unsubscribe = documents.subscribe(() => {
    // Invalidate after the read resolves but before the preview adopts it.
    unsubscribe();
    documents.invalidate(file.path);
  }, file.path);

  try {
    await expect(documents.loadPreviewSource(file.path, firstIdentity)).rejects.toThrow(
      "changed while loading",
    );
    documents.deferRefresh(file.path);
    expect(documents.isRefreshDeferred(file.path)).toBe(true);
    expect(documents.cached(file.path)).toBeUndefined();
    await expect(documents.loadPreviewSource(file.path, firstIdentity)).rejects.toThrow(
      "being refreshed",
    );
    expect(await documents.recognize(file.path)).toBe(false);
    expect(cachedRead).toHaveBeenCalledTimes(1);
    documents.invalidate(file.path);
    expect(documents.isRefreshDeferred(file.path)).toBe(false);
    const current = await documents.loadPreviewSource(file.path, nextIdentity);
    const proof = documents.safeStaticProof(file.path);
    expect(proof).toBeDefined();
    await expect(documents.loadPreviewSource(file.path, firstIdentity)).rejects.toThrow(
      "changed while loading",
    );
    expect(current.safeSvg).toBe(next.value.svg);
    expect(documents.cached(file.path)).toBe(current);
    expect(documents.safeStaticProof(file.path)).toBe(proof);
    documents.deferRefresh(file.path);
    expect(documents.cached(file.path)).toBeUndefined();
    expect(await documents.recognize(file.path)).toBe(false);
    expect(documents.safeStaticProof(file.path)).toBeUndefined();
    expect(cachedRead).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    documents.dispose();
  }
});

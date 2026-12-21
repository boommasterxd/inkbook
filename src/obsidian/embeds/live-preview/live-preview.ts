import {
  type EditorState,
  type Extension,
  Prec,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";

import type { EmbedIntegrationPorts } from "../presentation/presentation-port";
import { LIVE_PREVIEW_ZOOM_SCROLL_EXTENSION } from "./live-preview-zoom-scroll";
import { LivePreviewBlocks } from "./live-preview-blocks";
import { LivePreviewEntrances } from "./live-preview-entrances";
import { documentRecognitionChanged } from "./live-preview-recognition-effects";

export interface LivePreviewContext {
  readonly enabled: boolean;
  readonly sourcePath: string | undefined;
}

const SUPPRESSED_EMBED_ANCESTORS = new Set([
  "BlockComment",
  "CodeBlock",
  "Comment",
  "Escape",
  "FencedCode",
  "HTMLComment",
  "InlineCode",
  "LineComment",
]);

export function isExecutableEmbedSyntax(view: EditorView, from: number, to: number): boolean {
  return isExecutableEmbedState(view.state, from, to);
}

function isExecutableEmbedState(state: EditorState, from: number, to: number): boolean {
  if (from < 0 || to <= from || !syntaxTreeAvailable(state, to)) {
    return false;
  }
  let suppressed = false;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.to <= from || node.from >= to) {
        return;
      }
      if (SUPPRESSED_EMBED_ANCESTORS.has(node.name)) {
        suppressed = true;
      }
    },
    from,
    to,
  });
  return !suppressed;
}

function livePreviewContext(view: EditorView): LivePreviewContext {
  return livePreviewStateContext(view.state);
}

function livePreviewStateContext(state: EditorState): LivePreviewContext {
  return {
    enabled: state.field(editorLivePreviewField, false) ?? false,
    sourcePath: state.field(editorInfoField, false)?.file?.path,
  };
}

export function shouldRefreshLivePreview(
  update: Pick<ViewUpdate, "docChanged" | "viewportChanged">,
  previous: LivePreviewContext,
  current: LivePreviewContext,
): boolean {
  return (
    update.docChanged ||
    update.viewportChanged ||
    previous.enabled !== current.enabled ||
    previous.sourcePath !== current.sourcePath
  );
}

function recognizeVisibleEmbeds(
  view: EditorView,
  blocks: LivePreviewBlocks,
  ports: EmbedIntegrationPorts,
  recognition: LivePreviewRecognition,
): void {
  const pending = new Set<string>();
  const nativeRanges = nativeReplacementRanges(view);
  blocks.visitVisible([...view.visibleRanges, ...nativeRanges], (embed) => {
    const { documentId } = embed.resolved;
    if (pending.has(documentId) || ports.documents.cached(documentId) !== undefined) {
      return;
    }
    if (isExecutableEmbedSyntax(view, embed.from, embed.to)) {
      pending.add(documentId);
      recognition.recognize(documentId);
    } else {
      recognition.unavailable(documentId);
    }
  });
}

/** Native image replacements hide source from visibleRanges; folded sections stay excluded. */
function nativeReplacementRanges(
  view: EditorView,
): readonly { readonly from: number; readonly to: number }[] {
  return view.viewportLineBlocks.filter((block) => {
    const first = view.state.doc.lineAt(block.from);
    return Math.max(block.from, block.to - 1) <= first.to;
  });
}

export function createLivePreviewExtension(ports: EmbedIntegrationPorts): Extension {
  const entrances = StateField.define<LivePreviewEntrances>({
    create: (state) => new LivePreviewEntrances(livePreviewStateContext(state).sourcePath),
    update: (value, transaction) =>
      value.update(transaction.changes, livePreviewStateContext(transaction.state).sourcePath),
  });
  const blockDecorations = StateField.define<LivePreviewBlockState>({
    create: (state) => ({
      context: livePreviewStateContext(state),
      blocks: LivePreviewBlocks.create(
        state,
        ports,
        state.field(entrances),
        livePreviewStateContext(state),
      ),
    }),
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.blocks.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(field).blocks.decorations),
    ],
    update: (value, transaction) => {
      const previousContext = value.context;
      const currentContext = livePreviewStateContext(transaction.state);
      if (
        transaction.docChanged &&
        previousContext.enabled === currentContext.enabled &&
        previousContext.sourcePath === currentContext.sourcePath
      ) {
        const blocks = value.blocks.mapPlainTextEdit(transaction);
        if (blocks !== undefined) {
          return { context: currentContext, blocks };
        }
      }
      if (
        transaction.docChanged ||
        previousContext.enabled !== currentContext.enabled ||
        previousContext.sourcePath !== currentContext.sourcePath
      ) {
        return {
          context: currentContext,
          blocks: LivePreviewBlocks.create(
            transaction.state,
            ports,
            transaction.state.field(entrances),
            currentContext,
          ),
        };
      }
      if (transaction.effects.length === 0) {
        return value;
      }
      const blocks = refreshRecognizedBlocks(value.blocks, transaction, ports, entrances);
      return blocks === value.blocks ? value : { context: currentContext, blocks };
    },
  });
  return Prec.highest([
    LIVE_PREVIEW_ZOOM_SCROLL_EXTENSION,
    entrances,
    blockDecorations,
    ViewPlugin.fromClass(
      class {
        #context: LivePreviewContext;
        readonly #recognition: LivePreviewRecognition;

        constructor(view: EditorView) {
          this.#context = livePreviewContext(view);
          this.#recognition = subscribeRecognitions(view, ports, blockDecorations);
          recognizeVisibleEmbeds(
            view,
            view.state.field(blockDecorations).blocks,
            ports,
            this.#recognition,
          );
        }

        update(update: ViewUpdate): void {
          const context = livePreviewContext(update.view);
          const syntaxChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
          if (syntaxChanged || shouldRefreshLivePreview(update, this.#context, context)) {
            recognizeVisibleEmbeds(
              update.view,
              update.state.field(blockDecorations).blocks,
              ports,
              this.#recognition,
            );
          }
          this.#context = context;
        }

        destroy(): void {
          this.#recognition.dispose();
        }
      },
    ),
  ]);
}

interface LivePreviewBlockState {
  readonly context: LivePreviewContext;
  readonly blocks: LivePreviewBlocks;
}

function refreshRecognizedBlocks(
  blocks: LivePreviewBlocks,
  transaction: Transaction,
  ports: EmbedIntegrationPorts,
  entrances: StateField<LivePreviewEntrances>,
): LivePreviewBlocks {
  let changed: Set<string> | undefined;
  for (const effect of transaction.effects) {
    if (effect.is(documentRecognitionChanged)) {
      for (const id of effect.value) {
        changed ??= new Set();
        changed.add(id);
      }
    }
  }
  return changed === undefined
    ? blocks
    : blocks.refresh(changed, ports, transaction.state.field(entrances));
}

interface LivePreviewRecognition {
  recognize(id: string): void;
  unavailable(id: string): void;
  dispose(): void;
}

/** Publish terminal results and declined reads together, outside the CodeMirror update. */
function subscribeRecognitions(
  view: EditorView,
  { documents }: EmbedIntegrationPorts,
  field: StateField<LivePreviewBlockState>,
): LivePreviewRecognition {
  let disposed = false;
  const reads = new Map<string, Promise<unknown>>();
  const pending = new Map<string, "refresh" | "settled">();
  const has = (id: string): boolean => view.state.field(field).blocks.has(id);

  const enqueue = (id: string, reason: "refresh" | "settled"): void => {
    const ownerWindow = view.dom.ownerDocument.defaultView;
    if (disposed || ownerWindow === null || !has(id)) {
      return;
    }
    if (pending.size === 0) {
      ownerWindow.queueMicrotask(flush);
    }
    pending.set(id, reason);
  };
  const recognize = (id: string): void => {
    if (reads.has(id)) {
      return;
    }
    const read = documents.recognize(id, view.dom.ownerDocument.defaultView);
    reads.set(id, read);
    const finish = (): void => {
      // The subscription normally consumes the read. A refusal or cancellation
      // can settle without a cache notification and must release its line.
      if (reads.get(id) === read) {
        reads.delete(id);
        enqueue(id, "settled");
      }
    };
    void read.then(finish, finish);
  };
  function flush(): void {
    const changed: string[] = [];
    for (const [id, reason] of pending) {
      if (
        !has(id) ||
        reads.has(id) ||
        (reason === "settled" && documents.isRefreshDeferred?.(id))
      ) {
        continue;
      }
      if (reason === "refresh" && documents.cached(id) === undefined) {
        recognize(id);
      } else {
        changed.push(id);
      }
    }
    pending.clear();
    if (changed.length > 0) {
      view.dispatch({ effects: documentRecognitionChanged.of(changed) });
    }
  }
  const release = documents.subscribe((id) => {
    reads.delete(id);
    enqueue(id, "refresh");
  });
  return {
    recognize,
    unavailable(id) {
      if (!reads.has(id) && !pending.has(id)) {
        enqueue(id, "settled");
      }
    },
    dispose() {
      disposed = true;
      reads.clear();
      pending.clear();
      release();
    },
  };
}

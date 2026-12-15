import type {
  InkElementV1,
  TextElementV2,
  TextStyleV2,
  TextTableLayoutV2,
} from "../../../domain/schema/public";
import { type PreviewTextFallback, createPreviewTextContainer } from "./preview-text-alternative";
import type { TextMarkdownBlock, TextMarkdownRun } from "../../../domain/text/text-types";
import type { PreviewContentIdentity } from "./safe-preview-svg";
import type { PreviewIdleScheduler } from "./preview-idle-scheduler";
import { consumeSerializationSteps } from "../../../persistence/serialization/output/serialization-model-preparation";
import { findStaticSvgTokenSteps } from "../../../persistence/export/static-svg-scanner";
import { parseRuntimeInput } from "../../../persistence/worker/runtime/model/parse-runtime-input";
import { parseTextMarkdownSteps } from "../../../domain/text/markdown-parser";

interface PreviewTextSource {
  readonly identity: PreviewContentIdentity;
  readonly fallback: PreviewTextFallback;
  canPublish(): boolean;
  loadMarkup(signal: AbortSignal): string | Promise<string>;
}

/** Publishes a DOM-only reading alternative without changing preview readiness. */
export class PreviewStructuredText {
  #content: HTMLElement | undefined;
  #next: PreviewTextSource | undefined;
  #abort: AbortController | undefined;

  public constructor(
    private readonly button: HTMLButtonElement,
    private readonly scheduler: PreviewIdleScheduler,
  ) {
    button.addEventListener("focus", this.#focus);
    button.addEventListener("blur", this.#blur);
  }

  public publish(source: PreviewTextSource): void {
    this.cancel();
    this.#replaceContent(source.fallback.content);
    this.#next = source.fallback.paragraphs.length === 0 ? undefined : source;
    if (this.button.ownerDocument.activeElement === this.button) {
      this.#focus();
    }
  }

  public cancel(): void {
    this.#next = undefined;
    this.#blur();
  }

  public release(): void {
    this.cancel();
    this.#replaceContent(undefined);
  }

  public dispose(): void {
    this.release();
    this.button.removeEventListener("focus", this.#focus);
    this.button.removeEventListener("blur", this.#blur);
  }

  readonly #blur = (): void => {
    this.#abort?.abort();
    this.#abort = undefined;
  };

  readonly #focus = (): void => {
    const source = this.#next;
    if (
      source === undefined ||
      this.#abort !== undefined ||
      this.button.hidden ||
      !this.button.isConnected
    ) {
      return;
    }
    const abort = new AbortController();
    this.#abort = abort;
    void this.#upgrade(source, abort.signal)
      .catch(() => undefined)
      .finally(() => {
        if (this.#abort === abort) {
          this.#abort = undefined;
          this.#next = undefined;
        }
      });
  };

  async #upgrade(source: PreviewTextSource, signal: AbortSignal): Promise<void> {
    const pending = this.scheduler.checkpoint(true, signal);
    if (pending !== undefined) {
      await pending;
    }
    signal.throwIfAborted();
    if (!source.canPublish()) {
      return;
    }
    const svg = await source.loadMarkup(signal);
    const context = { signal, checkpoint: () => this.scheduler.checkpoint(false, signal) };
    if (!(await consumeSerializationSteps(hasStructuredTextSteps(svg), context))) {
      return;
    }
    const parsed = await parseRuntimeInput(svg, context);
    if (
      !parsed.ok ||
      parsed.value.hash !== source.identity.outputHash ||
      parsed.value.snapshot.revision !== source.identity.revision
    ) {
      return;
    }
    const content = await consumeSerializationSteps(
      projectTextSteps(this.button.ownerDocument, parsed.value.snapshot.elements, source.fallback),
      context,
    );
    if (content !== undefined && !signal.aborted && !this.button.hidden && source.canPublish()) {
      this.#replaceContent(content);
    }
  }

  #replaceContent(content: HTMLElement | undefined): void {
    this.#content?.remove();
    this.#content = content;
    if (content !== undefined) {
      // The persistent label remains the preview button's sibling anchor.
      this.button.parentElement?.append(content);
    }
  }
}

const SCAN_SIZE = 16 * 1024;
const SCAN_OVERLAP = 64;

/** The marker only admits validation work. It never authorizes rendering metadata. */
function* hasStructuredTextSteps(svg: string): Generator<void, boolean> {
  const start = yield* findStaticSvgTokenSteps(svg, "<metadata ", 0, () => true);
  if (start < 0) {
    return false;
  }
  for (let cursor = start; cursor < svg.length; cursor += SCAN_SIZE) {
    const slice = svg.slice(cursor, cursor + SCAN_SIZE + SCAN_OVERLAP);
    const end = slice.indexOf("</metadata>");
    if (/"(?:math|tables)"\s*:\s*\[\s*\{/u.test(end < 0 ? slice : slice.slice(0, end))) {
      return true;
    }
    if (end >= 0) {
      return false;
    }
    yield;
  }
  return false;
}

function* projectTextSteps(
  document: Document,
  elements: readonly InkElementV1[],
  fallback: PreviewTextFallback,
): Generator<void, HTMLElement | undefined> {
  const content = createPreviewTextContainer(document);
  let field = 0;
  let enhanced = false;
  for (const element of elements) {
    if (element.kind === "text") {
      const structured = yield* projectFieldSteps(document, element);
      if (structured !== undefined) {
        content.append(structured);
        enhanced = true;
      } else {
        const paragraph = fallback.paragraphs[field];
        if (paragraph !== undefined) {
          content.append(paragraph.cloneNode(true));
        }
      }
      field += 1;
    }
    yield;
  }
  // The canonical matcher verifies field order. An incomplete fallback stays authoritative.
  return enhanced && field === fallback.paragraphs.length ? content : undefined;
}

function* projectFieldSteps(
  document: Document,
  field: TextElementV2,
): Generator<void, DocumentFragment | undefined> {
  const { math = [], tables = [] } = field.layout;
  if (math.length === 0 && tables.length === 0) {
    return undefined;
  }
  const formulas = new Map<number, number>();
  const grids = new Map<number, TextTableLayoutV2>();
  for (const formula of math) {
    if (formula.paths.length > 0) {
      formulas.set(formula.start, formula.end);
    }
    yield;
  }
  for (const table of tables) {
    grids.set(table.start, table);
    yield;
  }
  const content = document.createDocumentFragment();
  const parsed = yield* parseTextMarkdownSteps(field.source, field);
  let enhanced = false;
  for (const block of parsed.blocks) {
    const cursor = { index: 0, runs: block.runs };
    if (matchesTable(block, grids.get(block.start))) {
      const { table, hasContent } = yield* projectTableSteps(
        document,
        block.table,
        cursor,
        formulas,
        field.source,
      );
      if (hasContent || isVisible(field.style)) {
        content.append(table);
        enhanced = true;
      }
    } else {
      const paragraph = document.createElement("p");
      const mathAdded = yield* appendRunSteps(paragraph, cursor, Infinity, formulas, field.source);
      if (paragraph.hasChildNodes()) {
        content.append(paragraph);
      }
      enhanced ||= mathAdded;
    }
    yield;
  }
  return enhanced ? content : undefined;
}

function matchesTable(
  block: TextMarkdownBlock,
  grid: TextTableLayoutV2 | undefined,
): block is TextMarkdownBlock & { table: NonNullable<TextMarkdownBlock["table"]> } {
  return (
    block.table !== undefined &&
    grid?.end === block.end &&
    grid.columns === block.table.alignments.length &&
    grid.rowHeights.length === block.table.rows.length
  );
}

interface RunCursor {
  index: number;
  readonly runs: readonly TextMarkdownRun[];
}

function* projectTableSteps(
  document: Document,
  block: NonNullable<TextMarkdownBlock["table"]>,
  cursor: RunCursor,
  formulas: ReadonlyMap<number, number>,
  source: string,
): Generator<void, { table: HTMLTableElement; hasContent: boolean }> {
  const table = document.createElement("table");
  const head = table.createTHead();
  const body = table.createTBody();
  let hasContent = false;
  for (const [index, row] of block.rows.entries()) {
    const headRow = index === 0;
    const htmlRow = (headRow ? head : body).insertRow();
    for (const { contentEnd, contentStart } of row.cells) {
      const cell = document.createElement(headRow ? "th" : "td");
      if (headRow) {
        cell.scope = "col";
      }
      while ((cursor.runs[cursor.index]?.end ?? Infinity) <= contentStart) {
        cursor.index += 1;
        yield;
      }
      yield* appendRunSteps(cell, cursor, contentEnd, formulas, source);
      hasContent ||= cell.hasChildNodes();
      htmlRow.append(cell);
      yield;
    }
    yield;
  }
  return { table, hasContent };
}

function* appendRunSteps(
  parent: HTMLElement,
  cursor: RunCursor,
  end: number,
  formulas: ReadonlyMap<number, number>,
  source: string,
): Generator<void, boolean> {
  let mathAdded = false;
  for (let run = cursor.runs[cursor.index]; run !== undefined && run.start < end;) {
    if (isVisible(run.style)) {
      mathAdded = appendRun(parent, run, formulas, source) || mathAdded;
    }
    cursor.index += 1;
    run = cursor.runs[cursor.index];
    yield;
  }
  return mathAdded;
}

function appendRun(
  parent: HTMLElement,
  run: TextMarkdownRun,
  formulas: ReadonlyMap<number, number>,
  source: string,
): boolean {
  if (run.kind === "math" && formulas.get(run.start) === run.end && run.latex) {
    const math = parent.ownerDocument.createElement("span");
    math.setAttribute("role", "math");
    math.setAttribute("aria-label", run.latex);
    parent.append(math);
    return true;
  }
  parent.append(run.kind === "text" ? run.text : source.slice(run.start, run.end));
  return false;
}

function isVisible(style: TextStyleV2): boolean {
  return (
    style.opacity > 0 && (style.color.type === "theme-text" || !style.color.value.endsWith("00"))
  );
}

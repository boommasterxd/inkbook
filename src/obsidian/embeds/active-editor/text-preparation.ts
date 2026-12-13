import {
  CanvasTextMeasurer,
  type TextFontMeasurement,
} from "../../../rendering/text/canvas-text-measurer";
import {
  type FontResourceV2,
  type TextElementV2,
  type TextStyleV2,
  canonicalizeGeometryNumber,
} from "../../../domain/schema/public";
import type { PreparedTextTable, TextMeasurer } from "../../../rendering/text/text-layout-types";
import {
  TEXT_CODE_FONT_FAMILY,
  sameTextStyle,
  textTableFollowingGap,
} from "../../../domain/text/text-layout-style";
import {
  type TextFontBinding,
  TextFontBindingLookup,
  TextFontBindings,
  sameTextLayoutBindings,
  textBaseFontBinding,
  textFontBindingsSteps,
} from "./text-session-font-bindings";
import {
  type TextFontLibraryPort,
  TextSessionFonts,
  textFontRequest,
  textFontRequestKey,
} from "./text-session-fonts";
import type {
  TextMarkdownBlock,
  TextMarkdownDocument,
  TextMarkdownRun,
} from "../../../domain/text/text-types";
import type { ChangeDesc } from "@codemirror/state";
import type { EditableDocumentModel } from "../document-session/document-model-port";
import type { FontFaceRequest } from "../../../persistence/fonts/font-resources";
import { ObsidianTextMathRenderer } from "../../text/math-renderer";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import { TextSessionMathBaselines } from "./text-session-math-baselines";
import type { TextSourceRange } from "../../../domain/text/text-types";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { blockTextStyle } from "../../../rendering/text/text-layout-atoms";
import { layoutTextMarkdown } from "../../../rendering/text/text-layout";
import { layoutTextTable } from "../../../rendering/text/text-table-layout";
import { missingTextWhitespaceSteps } from "../../../rendering/text/text-layout-whitespace";
import { parseTextMarkdownSteps } from "../../../domain/text/markdown-parser";
import { preserveTextReflowOrigin } from "../../../domain/geometry/text-reflow";
import { textPaddingForReflow } from "../../../domain/geometry/text-padding";

export type { TextFontLibraryPort } from "./text-session-fonts";

interface TextRunMeasurement {
  readonly style: TextStyleV2;
  readonly run: TextMarkdownRun;
}

export class ActiveTextPreparation {
  readonly #model: EditableDocumentModel;
  readonly #scheduler: WorkScheduler;
  readonly #measurer: CanvasTextMeasurer;
  readonly math: ObsidianTextMathRenderer;
  readonly #fonts: TextSessionFonts;
  readonly #bindings = new TextFontBindings();
  #indexedBindings = new WeakMap<
    TextElementV2["layout"],
    { readonly element: TextElementV2; readonly bindings: readonly TextFontBinding[] }
  >();
  readonly #tables = new WeakMap<TextMarkdownBlock, PreparedTextTable>();
  public readonly mathBaselines = new TextSessionMathBaselines();
  #disposed = false;
  #parsed:
    | (Pick<TextElementV2, "source" | "style" | "ranges" | "paragraphs"> & {
        readonly document: TextMarkdownDocument;
        readonly requests: readonly FontFaceRequest[];
        readonly measurements: readonly TextRunMeasurement[];
      })
    | undefined;

  public constructor(options: {
    readonly model: EditableDocumentModel;
    readonly renderer: SvgSceneRenderer;
    readonly scheduler: WorkScheduler;
    readonly library?: TextFontLibraryPort;
  }) {
    this.#model = options.model;
    this.#scheduler = options.scheduler;
    this.#fonts = new TextSessionFonts(options);
    this.#measurer = new CanvasTextMeasurer(options.renderer.textDocument);
    this.math = new ObsidianTextMathRenderer(options.scheduler);
  }

  public async prepare(
    element: TextElementV2,
    signal: AbortSignal,
    options: { readonly preservePadding?: boolean } = {},
  ): Promise<TextElementV2> {
    this.#assertActive(signal);
    const { document, requests, measurements } = await this.#parse(element, signal);
    const previous = this.#model.store?.get(element.id)?.element;
    let retained;
    if (this.#bindings.id === element.id) {
      ({ retained } = this.#bindings);
    } else {
      if (previous?.kind === "text") {
        retained = await this.#indexBindings(previous, signal);
      } else {
        retained = [];
      }
    }
    const base =
      this.#bindings.id === element.id
        ? this.#bindings.base
        : textBaseFontBinding(previous?.kind === "text" ? previous : element);
    const lookup =
      this.#bindings.id === element.id
        ? this.#bindings.snapshot()
        : new TextFontBindingLookup(retained, undefined, base);
    const faces = await this.#fonts.load(requests, signal, { retained, ...(base ? { base } : {}) });
    const baseFontResourceId =
      lookup.resolve(element.style) ??
      faces.get(textFontRequestKey(textFontRequest(element.style)))?.id;
    signal.throwIfAborted();
    const measure = this.#layoutMeasure(lookup, faces);
    await this.#measurer.prepareLineMetrics(this.#metricRequests(measurements, measure), {
      scheduler: this.#scheduler,
      signal,
    });
    const result = await layoutTextMarkdown(
      {
        document,
        width: element.width,
        style: element.style,
        ...(element.layout.padding === undefined
          ? {}
          : {
              padding: options.preservePadding
                ? element.layout.padding
                : textPaddingForReflow(
                    element,
                    previous?.kind === "text" ? previous.style.fontSize : undefined,
                  ),
            }),
        ...(baseFontResourceId ? { baseFontResourceId } : {}),
      },
      {
        measure,
        math: this.math,
        scheduler: this.#scheduler,
        signal,
        onTablePrepared: (block, layout) => this.#tables.set(block, layout),
      },
    );
    const height = canonicalizeGeometryNumber(result.height);
    const prepared = preserveTextReflowOrigin(element, {
      ...element,
      height,
      layout: result.layout,
    });
    await this.#indexBindings(prepared, signal);
    return prepared;
  }

  public async open(element: TextElementV2, signal: AbortSignal): Promise<void> {
    this.#assertActive(signal);
    const bindings = await this.#indexBindings(element, signal);
    const base = textBaseFontBinding(element);
    const { document, requests } = await this.#parse(element, signal);
    const faces = await this.#fonts.load(requests, signal, {
      retained: bindings,
      preserveEmbedded: true,
      ...(base ? { base } : {}),
    });
    await this.mathBaselines.open(element, document, {
      measure: this.#layoutMeasure(new TextFontBindingLookup(bindings, undefined, base), faces),
      native: this.#measurer,
      scheduler: this.#scheduler,
      signal,
      fontIdentity: this.#fonts.identity,
    });
    this.#assertActive(signal);
    this.#bindings.adopt(element.id, bindings, base);
  }

  public async prepareTable(
    block: TextMarkdownBlock,
    element: TextElementV2,
    width: number,
    signal: AbortSignal,
  ) {
    this.#assertActive(signal);
    const cached = this.#tables.get(block);
    if (cached?.table.width === width) {
      return cached;
    }
    const { requests } = await this.#parse(element, signal);
    const lookup = this.#bindings.snapshot();
    const faces = await this.#fonts.load(requests, signal, {
      retained: this.#bindings.retained,
      ...(this.#bindings.base ? { base: this.#bindings.base } : {}),
    });
    const layout = await layoutTextTable(
      block,
      { width, top: 0, style: element.style },
      {
        measure: this.#layoutMeasure(lookup, faces),
        math: this.math,
        scheduler: this.#scheduler,
        signal,
      },
      element.source,
    );
    this.#tables.set(block, layout);
    return layout;
  }

  public async repairWhitespaceLayout(
    element: TextElementV2,
    signal: AbortSignal,
  ): Promise<TextElementV2> {
    const document = this.document(element);
    return document &&
      (await this.#complete(
        missingTextWhitespaceSteps(
          document,
          element.layout,
          textTableFollowingGap(element.style.fontSize),
        ),
        signal,
      ))
      ? this.prepare(element, signal, { preservePadding: true })
      : element;
  }

  public adopt(element: TextElementV2): void {
    if (this.#disposed) {
      return;
    }
    this.mathBaselines.adopt(element);
    const indexed = this.#indexedBindings.get(element.layout);
    if (indexed && sameTextLayoutBindings(indexed.element, element)) {
      this.#bindings.adopt(element.id, indexed.bindings, textBaseFontBinding(element));
    }
  }

  public mapChanges(changes: ChangeDesc): void {
    this.mathBaselines.clear();
    this.#indexedBindings = new WeakMap();
    this.#bindings.map(changes);
  }

  public clearBindings(): void {
    this.mathBaselines.clear();
    this.#indexedBindings = new WeakMap();
    this.#bindings.clear();
  }

  public readonly resolveFontResourceId = (
    style: TextStyleV2,
    range?: TextSourceRange,
  ): string | undefined =>
    this.#bindings.snapshot().resolve(style, range) ?? this.#fonts.resource(style)?.id;

  public readonly fontResourceBoundaries = (start: number, end: number): readonly number[] =>
    this.#bindings.snapshot().boundaries(start, end);

  #layoutMeasure(
    lookup: TextFontBindingLookup,
    faces: ReadonlyMap<string, FontResourceV2>,
  ): TextMeasurer {
    return {
      measure: (text, style, id) => this.#measurer.measure(text, style, id),
      resolveFontResourceId: (style, range) =>
        lookup.resolve(style, range) ?? faces.get(textFontRequestKey(textFontRequest(style)))?.id,
      fontResourceBoundaries: (start, end) => lookup.boundaries(start, end),
    };
  }

  *#metricRequests(
    measurements: readonly TextRunMeasurement[],
    measure: TextMeasurer,
  ): Generator<TextFontMeasurement> {
    for (const { run, style } of measurements) {
      const direct = run.contentEnd - run.contentStart === run.text.length;
      let start = direct ? run.contentStart : run.start;
      const end = direct ? run.contentEnd : run.end;
      const boundaries = direct ? (measure.fontResourceBoundaries?.(start, end) ?? []) : [];
      for (const to of [...boundaries, end]) {
        const fontResourceId = measure.resolveFontResourceId?.(style, { start, end: to });
        yield { style, ...(fontResourceId === undefined ? {} : { fontResourceId }) };
        start = to;
      }
    }
  }

  async #indexBindings(
    element: TextElementV2,
    signal: AbortSignal,
  ): Promise<readonly TextFontBinding[]> {
    this.#assertActive(signal);
    const cached = this.#indexedBindings.get(element.layout);
    if (cached && sameTextLayoutBindings(cached.element, element)) {
      return cached.bindings;
    }
    const bindings = await this.#complete(textFontBindingsSteps(element), signal);
    this.#assertActive(signal);
    this.#indexedBindings.set(element.layout, { element, bindings });
    return bindings;
  }

  #assertActive(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.#disposed) {
      throw new Error("Text preparation disposed.");
    }
  }

  async #complete<T>(steps: Generator<void, T>, signal: AbortSignal): Promise<T> {
    let step = steps.next();
    while (!step.done) {
      const pending = this.#scheduler.checkpoint(signal, "frame");
      if (pending !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        await pending;
      }
      this.#assertActive(signal);
      step = steps.next();
    }
    return step.value;
  }

  public document(element: TextElementV2): TextMarkdownDocument | undefined {
    return this.#matches(element) ? this.#parsed?.document : undefined;
  }

  #matches(element: TextElementV2): boolean {
    const previous = this.#parsed;
    return (
      previous !== undefined &&
      previous.source === element.source &&
      sameTextStyle(previous.style, element.style) &&
      previous.ranges === element.ranges &&
      previous.paragraphs === element.paragraphs
    );
  }

  async #parse(element: TextElementV2, signal: AbortSignal) {
    this.#assertActive(signal);
    if (this.#matches(element)) {
      return this.#parsed!;
    }
    const document = await this.#complete(parseTextMarkdownSteps(element.source, element), signal);
    const requests = new Map<string, FontFaceRequest>();
    const measurements: TextRunMeasurement[] = [];
    const include = (style: TextElementV2["style"]) => {
      const request = textFontRequest(style);
      requests.set(`${request.family}:${request.weight}:${request.style}`, request);
    };
    let hasGlyphs = false;
    let preparingMath = false;
    for (const block of document.blocks) {
      if (block.list) {
        include(blockTextStyle(block, element.style));
        hasGlyphs = true;
      }
      for (const run of block.runs) {
        const style = blockTextStyle(
          block,
          run.code ? { ...run.style, fontFamily: TEXT_CODE_FONT_FAMILY } : run.style,
        );
        if (run.kind === "text" && run.text.length > 0) {
          include(style);
          measurements.push({ style, run });
          hasGlyphs = true;
        } else if (run.kind === "math") {
          include({ ...style, fontFamily: TEXT_CODE_FONT_FAMILY });
          if (!preparingMath) {
            preparingMath = true;
            void this.math.prepare(signal);
          }
        }
        const pending = this.#scheduler.checkpoint(signal, "frame");
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        this.#assertActive(signal);
      }
    }
    this.#assertActive(signal);
    if (!hasGlyphs) {
      include(element.style);
    }
    this.#parsed = {
      source: element.source,
      style: element.style,
      ranges: element.ranges,
      paragraphs: element.paragraphs,
      document,
      requests: [...requests.values()],
      measurements,
    };
    return this.#parsed;
  }

  public dispose(): void {
    this.#disposed = true;
    this.#indexedBindings = new WeakMap();
    this.mathBaselines.clear();
    this.#measurer.dispose();
    this.math.dispose();
    this.#fonts.dispose();
    this.#bindings.clear();
    this.#parsed = undefined;
  }
}

import {
  MAX_TEXT_LAYOUT_ITEMS,
  MAX_TEXT_SOURCE_LENGTH,
} from "../../domain/schema/text-validation-primitives";
import { TEXT_LINE_HEIGHT, textTableFollowingGap } from "../../domain/text/text-layout-style";
import type {
  TextLayoutLineV2,
  TextLayoutV2,
  TextMathLayoutV2,
  TextStyleV2,
  TextTableLayoutV2,
} from "../../domain/schema/public";
import {
  type TextLayoutPorts,
  type TextLayoutRequest,
  type TextLayoutResult,
  type TextLineStrut,
  admitTextLayout,
} from "./text-layout-types";
import { blockTextStyle, textLayoutAtoms } from "./text-layout-atoms";
import { TextLineBuilder } from "./text-line-builder";
import type { TextMarkdownBlock } from "../../domain/text/text-types";
import { canonicalizeGeometryNumber } from "../../domain/schema/canonical";
import { collectTextGlyphStruts } from "./text-layout-strut";
import { layoutTextTable } from "./text-table-layout";
import { textBlockBaseStyle } from "../../domain/text/text-layout-style";
import { textContentWidth } from "../../domain/geometry/text-padding";

/** Position changes reuse this field-local artifact; only text, fonts, style or width require layout. */
export async function layoutTextMarkdown(
  request: TextLayoutRequest,
  ports: TextLayoutPorts,
): Promise<TextLayoutResult> {
  const padding = request.padding ?? 0;
  const width = textContentWidth(request.width, padding);
  if (request.document.source.length > MAX_TEXT_SOURCE_LENGTH) {
    throw new Error("Text exceeds the supported source size.");
  }
  const layout: TextLayoutDraft = {
    version: 1,
    lines: [],
    math: [],
    ...(request.padding === undefined ? {} : { padding }),
  };
  const struts = await collectTextGlyphStruts(request.document, ports);
  const baseFontResourceId = struts.first?.fontResourceId ?? request.baseFontResourceId;
  if (baseFontResourceId !== undefined) {
    layout.baseFontResourceId = baseFontResourceId;
  }
  let top = padding;
  const capacity = { items: 0, pathCharacters: 0 };
  for (const block of request.document.blocks) {
    const handoff = admitTextLayout(ports);
    if (handoff) {
      // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
      await handoff;
    }
    const style = blockTextStyle(
      block,
      textBlockBaseStyle(request.style, block.kind === "heading"),
    );
    const strut = struts.blocks.get(block) ?? {
      style,
      ...(baseFontResourceId === undefined ? {} : { fontResourceId: baseFontResourceId }),
    };
    // oxlint-disable-next-line no-await-in-loop -- The next block starts at this block's measured bottom.
    const content = await layoutBlock(
      block,
      { width, top, style, strut },
      ports,
      request.document.source,
    );
    appendPreparedBlock(layout, content, padding, capacity);
    top = nextBlockTop(content, request.style.fontSize, block.end < request.document.source.length);
  }
  const handoff = admitTextLayout(ports);
  if (handoff) {
    await handoff;
  }
  return {
    layout,
    height: canonicalizeGeometryNumber(
      (top > padding ? top - padding : request.style.fontSize * TEXT_LINE_HEIGHT) + padding * 2,
    ),
  };
}

interface PreparedTextBlock {
  readonly lines: TextLayoutLineV2[];
  readonly math: TextMathLayoutV2[];
  readonly table?: TextTableLayoutV2;
  readonly top: number;
  readonly strutFontResourceId?: string;
}

interface TextLayoutDraft extends TextLayoutV2 {
  lines: TextLayoutLineV2[];
  math: TextMathLayoutV2[];
  tables?: TextTableLayoutV2[];
}

function appendPreparedBlock(
  layout: TextLayoutDraft,
  content: PreparedTextBlock,
  padding: number,
  capacity: { items: number; pathCharacters: number },
): void {
  if (content.table) {
    content.table.x = canonicalizeGeometryNumber(content.table.x + padding);
    (layout.tables ??= []).push(content.table);
    capacity.items += content.table.rowHeights.length + content.table.columns + 1;
  }
  if (layout.baseFontResourceId === undefined && content.strutFontResourceId !== undefined) {
    layout.baseFontResourceId = content.strutFontResourceId;
  }
  for (const line of content.lines) {
    capacity.items += line.runs.length + 1;
    line.x = canonicalizeGeometryNumber(line.x + padding);
  }
  for (const math of content.math) {
    math.x = canonicalizeGeometryNumber(math.x + padding);
    capacity.items += math.paths.length + 1;
    for (const path of math.paths) {
      capacity.pathCharacters += path.d.length;
    }
  }
  if (capacity.items > MAX_TEXT_LAYOUT_ITEMS || capacity.pathCharacters > 2_000_000) {
    throw new Error("Text layout exceeds the supported geometry size.");
  }
  layout.lines.push(...content.lines);
  layout.math.push(...content.math);
}

function nextBlockTop(content: PreparedTextBlock, fontSize: number, hasFollowing: boolean): number {
  return content.top + (content.table && hasFollowing ? textTableFollowingGap(fontSize) : 0);
}

async function layoutBlock(
  block: TextMarkdownBlock,
  request: {
    readonly width: number;
    readonly top: number;
    readonly style: TextStyleV2;
    readonly strut: TextLineStrut;
  },
  ports: TextLayoutPorts,
  source: string,
): Promise<PreparedTextBlock> {
  if (block.kind === "table") {
    const result = await layoutTextTable(block, request, ports, source);
    ports.onTablePrepared?.(block, result);
    return { ...result, top: result.table.y + result.table.height };
  }
  const builder = new TextLineBuilder(
    block,
    request.width,
    request.top,
    request.style,
    ports,
    request.strut,
  );
  for await (const atom of textLayoutAtoms(block, ports, request.width, source)) {
    const pending = builder.append(atom);
    if (pending) {
      await pending;
    }
    if (builder.lines.length > MAX_TEXT_LAYOUT_ITEMS) {
      throw new Error("Text layout exceeds the supported item count.");
    }
  }
  return {
    lines: builder.lines,
    math: builder.math,
    top: builder.finish(),
    ...(builder.strutFontResourceId === undefined
      ? {}
      : { strutFontResourceId: builder.strutFontResourceId }),
  };
}

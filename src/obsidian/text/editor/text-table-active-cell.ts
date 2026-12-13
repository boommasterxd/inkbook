import type { MountedTextTable } from "./text-table-mount";
import type { TextMarkdownTableCell } from "../../../domain/text/text-types";
import type { TextStyleV2 } from "../../../domain/schema/public";
import type { TextTableCellView } from "./text-table-cell-view";
import { textBlockBaseStyle } from "../../../domain/text/text-layout-style";

export interface ActiveTextTableCell {
  readonly table: MountedTextTable;
  readonly host: HTMLElement;
  readonly editor: TextTableCellView;
  row: number;
  column: number;
  start: number;
  end: number;
  height: number | undefined;
  geometry?: string;
  preview?: { readonly base: TextMarkdownTableCell; readonly cell: TextMarkdownTableCell };
}

export function refreshTextTableCell(
  active: ActiveTextTableCell,
  style: () => TextStyleV2,
  source: () => string,
): void {
  const { context } = active.table;
  const { view, block, width } = context;
  const descriptor = block.table!;
  const cell = descriptor.rows[active.row]?.cells[active.column];
  const start = Math.min(view.state.doc.length, active.start);
  const end = Math.max(start, Math.min(view.state.doc.length, active.end));
  const columns = descriptor.alignments.length;
  const left = (width * active.column) / columns;
  const top = context.rowTop(active.row);
  const geometry = `${String(left)}:${String(top)}:${String(width / columns)}`;
  if (active.geometry !== geometry) {
    active.geometry = geometry;
    active.host.style.setProperty("left", `${String(left)}px`);
    active.host.style.setProperty("top", `${String(top)}px`);
    active.host.style.setProperty("width", `${String(width / columns)}px`);
  }
  const selection = view.state.selection.main;
  if (
    cell &&
    (active.preview?.base !== cell ||
      active.preview.cell.contentStart !== start ||
      active.preview.cell.contentEnd !== end)
  ) {
    active.preview = { base: cell, cell: { ...cell, contentStart: start, contentEnd: end } };
  }
  active.editor.sync(
    view.state.doc.sliceString(start, end),
    {
      anchor: selection.anchor - start,
      head: selection.head - start,
    },
    {
      style: textBlockBaseStyle(style(), active.row === 0),
      width: width / columns,
      alignment: descriptor.alignments[active.column] ?? "left",
      ...(cell && context.source.eq(view.state.doc)
        ? { block, cell: active.preview!.cell, parentSource: source() }
        : {}),
    },
  );
  context.setEditingCell(
    cell ? { start: cell.contentStart, end: cell.contentEnd } : undefined,
    active.height,
  );
}

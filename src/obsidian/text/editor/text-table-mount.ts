import type { TextFieldEditorOptions, TextTableMount } from "./text-field-editor-types";
import { TextTableControls, type TextTableUiAction } from "./text-table-controls";
import type { TextTableHover } from "./text-table-hover";
import { TextTableSourceMap } from "./text-table-source-map";

/** Owns the controls and source map while the mounted table gains a new render result. */
export class MountedTextTable {
  public readonly controls: TextTableControls;
  public readonly sourceMap: TextTableSourceMap;

  public constructor(
    public context: TextTableMount,
    options: TextFieldEditorOptions,
    hover: TextTableHover,
    onAction: (table: MountedTextTable, action: TextTableUiAction) => void,
    activeCell: (
      table: MountedTextTable,
    ) => { readonly row: number; readonly column: number } | undefined,
  ) {
    this.sourceMap = new TextTableSourceMap(context.source);
    this.controls = new TextTableControls({
      hover,
      node: context.node,
      coordinates: options.surfaceCoordinates,
      view: context.view,
      signal: context.signal,
      ...(options.tableUi ? { ui: options.tableUi } : {}),
      onAction: (action) => onAction(this, action),
      activeCell: () => activeCell(this),
      layout: () => this.context,
      shape: () => {
        const { rows, alignments } = this.context.block.table!;
        return { rows: rows.length, columns: alignments.length, alignments };
      },
    });
  }
}

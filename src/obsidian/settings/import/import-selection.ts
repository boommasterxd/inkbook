import { type ImportViewContext, renderImportFile } from "./import-findings";
import type { InkImportPreview } from "../../import/types";
import { selectInkImportSources } from "../../import/selection";

export type ImportSelectionChange =
  | { readonly kind: "source"; readonly path: string; readonly selected: boolean }
  | { readonly kind: "all"; readonly selected: boolean };

function indexNotes(preview: InkImportPreview, selected: ReadonlySet<string>) {
  const sourceNotes = new Map(
    preview.sources.map((source) => [
      source.path,
      new Set(source.references.map((reference) => reference.notePath)),
    ]),
  );
  const noteCounts = new Map<string, number>();
  const countNotes = (path: string, delta: number): void => {
    for (const note of sourceNotes.get(path) ?? []) {
      if (preview.notes[note] === undefined) {
        continue;
      }
      const count = (noteCounts.get(note) ?? 0) + delta;
      if (count === 0) {
        noteCounts.delete(note);
      } else {
        noteCounts.set(note, count);
      }
    }
  };
  for (const path of selected) {
    countNotes(path, 1);
  }
  return { sourceNotes, countNotes, noteCounts };
}

function selectionHeader(
  container: HTMLElement,
  context: ImportViewContext,
  total: number,
  toggle: (include: boolean) => void,
) {
  const { localization } = context;
  const label = container.createEl("label", { cls: "inkbook-import-select-all" });
  const control = label.createEl("input", { type: "checkbox" });
  label.createSpan({ text: localization.t("import.selectAll") });
  const counter = label.createSpan({ cls: "inkbook-import-selection-count" });
  control.addEventListener("change", () => context.mutate(() => toggle(control.checked)));
  return (selected: number): void => {
    control.checked = selected === total;
    control.indeterminate = selected > 0 && selected < total;
    counter.textContent = localization.t("import.selectedFiles", {
      count: localization.number(selected),
      total: localization.number(total),
    });
  };
}

/** Keeps the full scan selection independent of the currently published page. */
export function createImportSelection(
  container: HTMLElement,
  preview: InkImportPreview,
  context: ImportViewContext,
  changed: (count: number, notes: number, change: ImportSelectionChange) => void,
) {
  const selected =
    context.state?.selection ?? new Set(preview.sources.map((source) => source.path));
  if (context.state !== undefined) {
    context.state.selection = selected;
  }
  const { sourceNotes, countNotes, noteCounts } = indexNotes(preview, selected);
  const updateHeader = selectionHeader(container, context, preview.sources.length, (include) => {
    selected.clear();
    noteCounts.clear();
    if (include) {
      for (const source of preview.sources) {
        selected.add(source.path);
        countNotes(source.path, 1);
      }
    }
    update({ kind: "all", selected: include });
  });
  updateHeader(selected.size);
  const update = (change: ImportSelectionChange): void => {
    updateHeader(selected.size);
    if (change.kind === "all") {
      for (const input of container.querySelectorAll<HTMLInputElement>(
        "input[data-inkbook-import-source]",
      )) {
        input.checked = change.selected;
      }
    }
    changed(selected.size, noteCounts.size, change);
  };
  return {
    selectedPaths: selected as ReadonlySet<string>,
    sourceNotes,
    noteCount: noteCounts.size,
    selectedCount: selected.size,
    snapshot: () => selectInkImportSources(preview, selected),
    renderFile: (row: HTMLElement, index: number): void => {
      const source = preview.sources[index]!;
      renderImportFile(row, source, {
        selected: selected.has(source.path),
        localization: context.localization,
        change: (include) => {
          if (selected.has(source.path) === include) {
            return;
          }
          context.mutate(() => {
            if (include) {
              selected.add(source.path);
            } else {
              selected.delete(source.path);
            }
            countNotes(source.path, include ? 1 : -1);
            update({ kind: "source", path: source.path, selected: include });
          });
        },
      });
    },
  };
}

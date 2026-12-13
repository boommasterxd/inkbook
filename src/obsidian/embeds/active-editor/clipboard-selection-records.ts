import type { EditableDocumentModel } from "../document-session/document-model-port";
import type { VersionedSelectionRecord } from "../../../persistence/clipboard/public";

export function selectionRecords(
  model: EditableDocumentModel,
  selection: ReadonlySet<string>,
): readonly VersionedSelectionRecord[] | null {
  const records: VersionedSelectionRecord[] = [];
  for (const id of selection) {
    const record = model.store.get(id);
    if (record === undefined) {
      return null;
    }
    records.push({
      geometryVersion: record.geometryVersion,
      id,
      paintVersion: record.paintVersion,
    });
  }
  return records;
}

export function currentSelectionRecords(
  model: EditableDocumentModel,
  expected: readonly VersionedSelectionRecord[],
): boolean {
  return expected.every((item) => {
    const current = model.store.get(item.id);
    return (
      current?.geometryVersion === item.geometryVersion &&
      current.paintVersion === item.paintVersion
    );
  });
}

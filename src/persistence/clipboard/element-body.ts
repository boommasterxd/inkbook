import type { ClipboardElementBodyV1, InkElementV1 } from "../../domain/schema/public";

export const createClipboardBody = (
  element: InkElementV1,
  documentIdToClipId: ReadonlyMap<string, string>,
  preserveUnlockedField = false,
): ClipboardElementBodyV1 => {
  const lock =
    element.locked === true || (preserveUnlockedField && element.locked !== undefined)
      ? { locked: element.locked }
      : {};
  if (element.kind !== "line" && element.kind !== "arrow") {
    const { id: _id, createdAt: _createdAt, locked: _locked, ...identityFree } = element;
    return { ...identityFree, ...lock };
  }

  const {
    id: _id,
    createdAt: _createdAt,
    locked: _locked,
    startConnection: _start,
    endConnection: _end,
    ...linearBody
  } = element;
  const remapConnection = (connection: typeof element.startConnection) => {
    if (connection === null) {
      return null;
    }
    const targetClipId = documentIdToClipId.get(connection.targetId);
    return targetClipId === undefined ? null : { targetClipId, anchor: connection.anchor };
  };
  return {
    ...linearBody,
    ...lock,
    startConnection: remapConnection(element.startConnection),
    endConnection: remapConnection(element.endConnection),
  };
};

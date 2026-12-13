import type { EditableDocumentModel } from "./document-model-port";

type StatelessEditableDocumentModel = Omit<
  EditableDocumentModel,
  | "mutationAvailability"
  | "page"
  | "revision"
  | "fontResources"
  | "imageResources"
  | "formatVersion"
>;

export function attachEditableDocumentState(
  model: StatelessEditableDocumentModel,
  state: {
    readonly mutationAvailability: () => EditableDocumentModel["mutationAvailability"];
    readonly fontResources?: () => EditableDocumentModel["fontResources"];
    readonly imageResources?: () => EditableDocumentModel["imageResources"];
    readonly formatVersion?: () => EditableDocumentModel["formatVersion"];
    readonly page: () => EditableDocumentModel["page"];
    readonly revision: () => EditableDocumentModel["revision"];
  },
): EditableDocumentModel {
  let formatVersion = state.formatVersion?.();
  return {
    ...model,
    get mutationAvailability() {
      return state.mutationAvailability();
    },
    get fontResources() {
      return state.fontResources?.();
    },
    get imageResources() {
      return state.imageResources?.();
    },
    get formatVersion() {
      let current: 1 | 2 | 3 | 4 | 5 | undefined;
      if (model.store.bandSize("image") > 0) {
        current = 5;
      } else {
        if (model.store.lockedCount > 0) {
          current = 4;
        } else {
          current = state.formatVersion?.();
        }
      }
      if (current !== undefined && (formatVersion === undefined || current > formatVersion)) {
        formatVersion = current;
      }
      return formatVersion;
    },
    get page() {
      return state.page();
    },
    get revision() {
      return state.revision();
    },
  };
}

import { EmbedPasteController, type EmbedPasteOutcome } from "./embed-paste";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";

import { editorInfoField } from "obsidian";
import { eventPathHasClass } from "./event-path";

export function createEmbedPasteExtension(
  controller: EmbedPasteController,
  report: (outcome: EmbedPasteOutcome) => void,
): Extension {
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      const clipboardText = event.clipboardData?.getData("text/plain");
      const info = view.state.field(editorInfoField, false);
      if (clipboardText === undefined || info?.editor === undefined || info.file === null) {
        return false;
      }
      const request = {
        clipboardText,
        editor: info.editor,
        insideInkWidget: eventPathHasClass(event, view.dom, "inkbook-root"),
        sourcePath: info.file.path,
      };
      if (!controller.canHandle(request)) {
        return false;
      }
      event.preventDefault();
      void controller.paste(request).then(report);
      return true;
    },
  });
}

import type { InputState } from "../../editor/input/input-types";
import type { ToolDefaultsV1 } from "../../domain/settings/types";
import { getIcon } from "obsidian";
import { toolIconId } from "../../rendering/ui/icon-ids";

/** Retains only the latest toolbar icon, including a missing-icon result. */
export function createToolCursorIcon(
  ownerDocument: Document,
): (tool: InputState["activeTool"], defaults: ToolDefaultsV1) => SVGSVGElement | undefined {
  let previousId: string | undefined;
  let previousIcon: SVGSVGElement | undefined;
  return (tool, defaults) => {
    const id = tool === "eraser" ? undefined : toolIconId(tool, defaults);
    if (id === previousId) {
      return previousIcon;
    }
    previousId = id;
    const source = id === undefined ? null : getIcon(id);
    previousIcon = source === null ? undefined : ownerDocument.importNode(source, true);
    return previousIcon;
  };
}

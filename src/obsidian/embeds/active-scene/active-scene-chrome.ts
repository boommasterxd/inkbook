import type { InkbookEditorChromeProps } from "../../../rendering/ui/editor-chrome";

import type { PendingEditorChrome } from "./editor-chrome-loader";
import { Platform } from "obsidian";
import { editorChromeLayoutKey } from "../../../rendering/ui/editor-chrome-snapshot";

interface ActiveSceneChromeController {
  chromeProps(): InkbookEditorChromeProps;
}

interface ActiveSceneChromeLayout {
  chromeChanged(layoutKey: string): void;
}

export interface ActiveSceneChromeElements {
  readonly chromeHost: HTMLDivElement;
  readonly container: HTMLDivElement;
  readonly editorChrome: HTMLDivElement;
}

export function createActiveSceneChromeElements(root: HTMLElement): ActiveSceneChromeElements {
  const editorChrome = root.createDiv({ cls: "inkbook-editor-chrome" });
  const chromeHost = editorChrome.createDiv({ cls: "inkbook-editor-chrome-host" });
  chromeHost.dataset.phone = String(Platform.isPhone);
  const container = editorChrome.createDiv({ cls: "inkbook-background-container" });
  return { chromeHost, container, editorChrome };
}

export class ActiveSceneChromeUpdates {
  public pending = false;
  #committedHistory = { canUndo: false, canRedo: false };

  public update(
    chrome: PendingEditorChrome | undefined,
    controller: ActiveSceneChromeController,
    layout: ActiveSceneChromeLayout,
    pending: boolean,
  ): void {
    this.pending = pending;
    if (chrome === undefined) {
      return;
    }
    const props = controller.chromeProps();
    const state = props.toolbarState;
    // New history actions wait for committed content; feedback and disabling never do.
    if (!pending) {
      this.#committedHistory = { canUndo: state.canUndo, canRedo: state.canRedo };
    }
    const toolbarState = {
      ...state,
      canUndo: state.canUndo && this.#committedHistory.canUndo,
      canRedo: state.canRedo && this.#committedHistory.canRedo,
    };
    const next = { ...props, toolbarState };
    chrome.update(next);
    layout.chromeChanged(editorChromeLayoutKey(next));
  }
}

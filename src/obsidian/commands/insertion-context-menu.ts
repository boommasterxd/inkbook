import { type Editor, type MarkdownFileInfo, type Menu, editorInfoField } from "obsidian";
import { type InkbookInsertionCommand, addInsertionContextMenuItem } from "./command-registry";
import { EditorView } from "@codemirror/view";
import type { EmptyLineInsertionController } from "./empty-line-insertion";

import type { Extension } from "@codemirror/state";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { eventPathHasClass } from "./event-path";

interface MenuTarget {
  readonly editor: Editor;
  readonly line: number | null;
}

export class InsertionContextMenuController {
  readonly #command: InkbookInsertionCommand;
  readonly #canInsert: EmptyLineInsertionController["canInsertAtLine"];
  #target: MenuTarget | undefined;
  #expiry: { readonly scheduler: WorkScheduler; readonly handle: number } | undefined;
  readonly #workScheduler: (ownerWindow: Window | null) => WorkScheduler;

  constructor(
    command: InkbookInsertionCommand,
    canInsert: EmptyLineInsertionController["canInsertAtLine"],
    workScheduler: (ownerWindow: Window | null) => WorkScheduler,
  ) {
    this.#command = command;
    this.#canInsert = canInsert;
    this.#workScheduler = workScheduler;
  }

  capture(editor: Editor, line: number | null, ownerWindow: Window): void {
    this.clear();
    this.#target = { editor, line };
    // Obsidian may populate the menu in a later listener, after a microtask checkpoint.
    const scheduler = this.#workScheduler(ownerWindow);
    this.#expiry = {
      scheduler,
      handle: scheduler.requestFrame(() => this.clear()),
    };
  }

  clear(): void {
    if (this.#expiry !== undefined) {
      this.#expiry.scheduler.cancelFrame(this.#expiry.handle);
      this.#expiry = undefined;
    }
    this.#target = undefined;
  }

  addItem(menu: Menu, editor: Editor, context: MarkdownFileInfo): void {
    const target = this.#target;
    this.clear();
    const line = target?.editor === editor ? target.line : editor.getCursor().line;
    const sourcePath = context.file?.path;
    if (line === null || sourcePath === undefined || !this.#canInsert(editor, sourcePath, line)) {
      return;
    }
    addInsertionContextMenuItem(this.#command, menu, editor, context, line);
  }
}

export function createInsertionContextMenuExtension(
  controller: InsertionContextMenuController,
): Extension {
  return EditorView.domEventObservers({
    contextmenu: (event, view) => {
      const editor = view.state.field(editorInfoField, false)?.editor;
      if (editor === undefined) {
        return;
      }
      if (event.button === 0 && !("pointerType" in event && event.pointerType === "touch")) {
        controller.clear();
        return;
      }
      const ownerWindow = view.dom.ownerDocument.defaultView;
      if (ownerWindow === null) {
        return;
      }
      const position = eventPathHasClass(event, view.dom, "inkbook-root")
        ? null
        : view.posAtCoords({ x: event.clientX, y: event.clientY });
      controller.capture(
        editor,
        position === null ? null : view.state.doc.lineAt(position).number - 1,
        ownerWindow,
      );
    },
  });
}

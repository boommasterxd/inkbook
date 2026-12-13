import {
  type KeyboardShortcutSettingsV1,
  createBuiltInKeyboardShortcuts,
} from "../../../../domain/settings/index";
import { PaneDocumentHistoryAdapter, type UnifiedHistoryDirection } from "../document-history";
import type { ActiveEditorActions } from "../controller-actions";
import type { ActiveEditorHistory } from "../history";

import type { ActiveEditorNavigation } from "../navigation/navigation";
import type { InkbookFeedbackCode } from "../../../feedback";
import type { InputPoint } from "../../../../editor/input/index";
import type { SynchronousClipboardData } from "../clipboard-reader";
import { WheelZoomModifiers } from "./wheel-zoom-modifiers";
import { resolveConfiguredShortcut } from "../../../../editor/input/index";
import { shouldHandleClipboardShortcut } from "../../../../persistence/clipboard/public";

export interface ActiveEditorKeyboardOptions {
  readonly activeElement: () => Element | null;
  readonly actions: ActiveEditorActions;
  readonly cancelGesture: () => boolean;
  readonly clearSelection: () => void;
  readonly closeFlyout: () => boolean;
  readonly history: ActiveEditorHistory;
  readonly keyboardShortcuts?: KeyboardShortcutSettingsV1;
  readonly navigation: ActiveEditorNavigation;
  readonly navigationEnabled: () => boolean;
  readonly ownerDocument: Document;
  readonly onFeedback: (code: InkbookFeedbackCode) => void;
  readonly onPendingChanged: (pending: boolean) => void;
  readonly openKeyboardMenu: (position: InputPoint) => void;
  readonly selectAll: () => void;
  readonly lastScreenPointer: () => InputPoint | null;
  readonly selectionSize: () => number;
  readonly canvasSelection?: {
    handle(event: KeyboardEvent): boolean;
    cancel(): boolean;
    dispose(): void;
  };
}

export class ActiveEditorKeyboardController {
  readonly #options: ActiveEditorKeyboardOptions;
  readonly #paneHistory: PaneDocumentHistoryAdapter;
  #shortcuts: KeyboardShortcutSettingsV1;
  readonly #unsubscribeHistory: () => void;
  readonly #wheelModifiers: WheelZoomModifiers | undefined;
  #pointerOver = false;

  public constructor(options: ActiveEditorKeyboardOptions) {
    this.#options = options;
    const ownerWindow = options.ownerDocument.defaultView;
    if (ownerWindow) {
      this.#wheelModifiers = new WheelZoomModifiers(ownerWindow);
    }
    this.#shortcuts = structuredClone(
      options.keyboardShortcuts ?? createBuiltInKeyboardShortcuts(),
    );
    this.#paneHistory = new PaneDocumentHistoryAdapter({
      redo: () => options.history.redoAsync(),
      undo: () => options.history.undoAsync(),
    });
    this.#unsubscribeHistory = options.history.subscribeCommitted(() =>
      this.#paneHistory.record("canvas"),
    );
  }

  public dispose(): void {
    this.#wheelModifiers?.dispose();
    this.#options.canvasSelection?.dispose();
    this.#unsubscribeHistory();
    this.#paneHistory.clear();
  }
  public cancelSelection(): void {
    this.#options.canvasSelection?.cancel();
  }

  public hasWheelModifier(event: WheelEvent): boolean {
    return this.#wheelModifiers?.matches(event) ?? false;
  }

  public handleKeyDown(event: KeyboardEvent): boolean {
    const textFieldFocused = this.#isTextField(event.target);
    if (textFieldFocused) {
      return false;
    }
    if (this.#options.canvasSelection?.handle(event)) {
      return true;
    }
    if (event.key === "F10" && event.shiftKey) {
      this.#options.openKeyboardMenu(this.#options.navigation.visibleCenter());
      return true;
    }
    if (isHistoryShortcut(event)) {
      return this.#handleUnifiedHistory(event.shiftKey ? "redo" : "undo");
    }
    if (event.key === "Escape") {
      return this.#handleEscape();
    }
    return (
      this.#handleConfiguredShortcut(event, true) || this.#handleFixedPasteShortcut(event, true)
    );
  }

  public handleDocumentKeyDown(event: KeyboardEvent): boolean {
    if (this.#isTextField(event.target)) {
      return false;
    }
    if (!this.#pointerOver) {
      return false;
    }
    if (isHistoryShortcut(event)) {
      return this.#handleUnifiedHistory(event.shiftKey ? "redo" : "undo");
    }
    return (
      this.#handleConfiguredShortcut(event, false) || this.#handleFixedPasteShortcut(event, false)
    );
  }

  public handlePendingClipboardKeyDown(event: KeyboardEvent): boolean {
    if (this.#isTextField(event.target)) {
      return false;
    }
    if (event.key === "Escape") {
      return this.#options.canvasSelection?.cancel() ?? false;
    }
    const action = resolveConfiguredShortcut(event, this.#shortcuts);
    if (action === "copy" || action === "cut") {
      if (!this.#clipboardActionAvailable(action, true)) {
        return false;
      }
      this.#options.actions.execute(action);
      return true;
    }
    return this.#handleFixedPasteShortcut(event, true);
  }

  public handleHoverZoom(event: KeyboardEvent): boolean {
    const action = resolveConfiguredShortcut(event, this.#shortcuts);
    if (action !== "zoom-in" && action !== "zoom-out") {
      return false;
    }
    return this.#handleZoom(event, action === "zoom-in" ? 1 : -1, false);
  }

  public updateShortcuts(shortcuts: KeyboardShortcutSettingsV1): void {
    this.#shortcuts = structuredClone(shortcuts);
  }

  #isTextField(target: EventTarget | null): boolean {
    const owner = this.#options.ownerDocument.defaultView;
    return (
      isEditableElement(owner !== null && target instanceof owner.Element ? target : null) ||
      isEditableElement(this.#options.activeElement())
    );
  }

  #handleZoom(event: KeyboardEvent, step: -1 | 1, surfaceOwned: boolean): boolean {
    if (
      event.view !== null &&
      event.view !== undefined &&
      event.view.document !== this.#options.ownerDocument
    ) {
      return false;
    }
    if ((!surfaceOwned && !this.#pointerOver) || this.#isTextField(event.target)) {
      return false;
    }
    if (!this.#options.navigationEnabled()) {
      return true;
    }
    return this.#options.navigation.updateKeyboardStep(
      step,
      this.#pointerOver ? this.#options.lastScreenPointer() : null,
    );
  }

  public handlePaste(data: SynchronousClipboardData | null, surfaceOwned = false): boolean {
    if ((!surfaceOwned && !this.#pointerOver) || this.#isTextField(null)) {
      return false;
    }
    return this.#options.actions.pasteFromClipboardData(data);
  }

  public recordMarkdownHistory(): void {
    this.#paneHistory.record("markdown");
  }

  public setPointerOver(pointerOver: boolean): void {
    this.#pointerOver = pointerOver;
  }

  #handleFixedPasteShortcut(event: KeyboardEvent, surfaceOwned: boolean): boolean {
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "v"
    ) {
      return false;
    }
    if ((!surfaceOwned && !this.#pointerOver) || !this.#options.actions.canClaimPasteShortcut) {
      return false;
    }
    this.#options.actions.shortcutPaste();
    return true;
  }

  #handleConfiguredShortcut(event: KeyboardEvent, surfaceOwned: boolean): boolean {
    const action = resolveConfiguredShortcut(event, this.#shortcuts);
    if (action === undefined) {
      return false;
    }
    if (action === "zoom-in" || action === "zoom-out") {
      return this.#handleZoom(event, action === "zoom-in" ? 1 : -1, surfaceOwned);
    }
    if (action === "select-all") {
      this.#options.selectAll();
      return true;
    }
    const canvasAction = action === "delete-selection" ? "delete" : action;
    if (
      (canvasAction === "copy" || canvasAction === "cut") &&
      !this.#clipboardActionAvailable(canvasAction, surfaceOwned)
    ) {
      return false;
    }
    if (
      canvasAction !== "copy" &&
      canvasAction !== "cut" &&
      !this.#options.actions.isAvailable(canvasAction)
    ) {
      return canvasAction === "delete" && this.#options.selectionSize() > 0;
    }
    this.#options.actions.execute(canvasAction);
    return true;
  }

  #clipboardActionAvailable(action: "copy" | "cut", surfaceOwned: boolean): boolean {
    return shouldHandleClipboardShortcut(action, {
      hasSelection: this.#options.selectionSize() > 0,
      hasValidInkPayload: this.#options.actions.hasPasteCandidate,
      pointerOverActiveEditor: surfaceOwned || this.#pointerOver,
      textFieldFocused: false,
    });
  }

  #handleEscape(): boolean {
    if (this.#options.closeFlyout()) {
      return true;
    }
    if (this.#options.canvasSelection?.cancel()) {
      return true;
    }
    if (this.#options.cancelGesture()) {
      return true;
    }
    if (this.#options.selectionSize() === 0) {
      return false;
    }
    this.#options.clearSelection();
    return true;
  }

  #handleUnifiedHistory(direction: UnifiedHistoryDirection): boolean {
    const outcome = this.#paneHistory.handleShortcut(direction, false);
    if (outcome.status === "lock-notice") {
      this.#options.onFeedback("history-lock-required");
      return true;
    }
    if (outcome.status !== "canvas") {
      return false;
    }
    this.#options.onPendingChanged(true);
    void outcome.completion
      .then((result) => {
        if (result.status === "failed") {
          this.#options.onFeedback("history-change-failed");
        }
      })
      .finally(() => this.#options.onPendingChanged(false));
    return true;
  }
}

function isHistoryShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "z";
}

function isEditableElement(element: Element | null): boolean {
  while (element !== null) {
    const tagName = element.tagName?.toLowerCase();
    if (tagName === "input" || tagName === "textarea" || tagName === "select") {
      return true;
    }
    const contentEditable = element.getAttribute?.("contenteditable");
    if (contentEditable !== null && contentEditable !== undefined) {
      return contentEditable.toLowerCase() !== "false";
    }
    element = element.parentElement;
  }
  return false;
}

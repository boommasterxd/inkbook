import { createSelectedTextToolbarIcon, textToolbarIcon } from "./text-toolbar-icon";
import type { ActiveEditorControllerOptions } from "./controller-types";
import type { ActiveEditorHandleInteraction } from "./previews/handle-interaction";
import type { ActiveEditorMenuController } from "./controller-menu";
import type { ActiveEditorNavigation } from "./navigation/navigation";
import type { ActiveEditorPointerController } from "./input/controller-pointer";
import type { ActivePointerCaptureOwner } from "./input/pointer-capture";
import type { ActiveTextSession } from "./text-session";
import { BUILT_IN_TEXT_FONT_OPTIONS } from "../../menus/text-style-controls";
import type { PreparedElementHistory } from "./prepared-element-history";
import type { SelectionFrameSession } from "../../../editor/selection/public";
import { TextEntryHandoff } from "./text-entry-handoff";
import { TextHandleHover } from "./text-handle-hover";
import { TextHandleInput } from "./text-handle-input";
import { createControllerStyleSession } from "./controller-interactions";
import { createControllerTextSession } from "./controller-text";

interface ControllerTextBindings {
  readonly menus: Pick<
    ActiveEditorMenuController,
    "configureTextEditing" | "closeToolbar" | "isStyleOpen" | "occlusionTop"
  >;
  readonly navigation: ActiveEditorNavigation;
  readonly handles: ActiveEditorHandleInteraction;
  readonly pointer: () => ActiveEditorPointerController;
  readonly captures: ActivePointerCaptureOwner;
  readonly selection: () => ReadonlySet<string>;
  readonly setSelection: (selection: ReadonlySet<string>) => void;
  readonly selectionFrames: SelectionFrameSession;
  readonly preparedHistory: PreparedElementHistory;
  readonly isEnabled: () => boolean;
  readonly onStateChanged: () => void;
  readonly onSelectionGeometryChanged: () => void;
  readonly onFinished: () => void;
}

/** Composes one authoritative text session with its shared Style-panel overrides. */
export function createControllerTextBindings(
  options: ActiveEditorControllerOptions,
  bindings: ControllerTextBindings,
) {
  const initialization: {
    session?: ActiveTextSession;
    handleInput?: TextHandleInput;
    entry?: TextEntryHandoff;
    hover?: TextHandleHover;
  } = {};
  const closeSourceStyle = () => {
    if (!bindings.menus.isStyleOpen) {
      return false;
    }
    bindings.menus.closeToolbar("immediate");
    return true;
  };
  const selectedIcon = createSelectedTextToolbarIcon(options.model.store, bindings.selection);
  const fontOptions = () => [
    ...BUILT_IN_TEXT_FONT_OPTIONS,
    ...(options.textFonts?.choices() ?? []),
  ];
  const styles = createControllerStyleSession(options, {
    ...bindings,
    preview: {
      renderer: options.renderer,
      pageToScreen: (point) => bindings.navigation.localPointFromPage(point),
      zoom: () => bindings.navigation.zoom,
      workScheduler: options.workScheduler,
      layout: options.selectionMoveLayout,
    },
    controlsOverride: () => initialization.session?.controls(styles.localization.t, fontOptions()),
    iconOverride: (tool) => {
      const summary = initialization.session?.styleSummary();
      return summary ? textToolbarIcon(summary) : selectedIcon(tool);
    },
    applyOverride: (id, value) => {
      if (!initialization.session?.active) {
        return false;
      }
      if (initialization.session.applyStyle(id, value)) {
        initialization.session.focusInput();
      }
      return true;
    },
    fontOptions,
  });
  const text = createControllerTextSession(options, {
    ...bindings,
    onStateChanged: () => {
      initialization.hover?.setDocument(
        initialization.session?.inputElement?.ownerDocument ?? options.renderer.textDocument,
      );
      bindings.onStateChanged();
    },
    onHeightChanged: (height, basis) =>
      bindings.handles.setTextEditingHeight(basis.id, height, basis),
    defaults: () => styles.defaults.text,
    onPointerDown: (event) => {
      closeSourceStyle();
      return (
        initialization.handleInput?.pointerDown(event) ||
        initialization.entry?.claim(event) ||
        false
      );
    },
    onEscape: closeSourceStyle,
    occlusionTop: () => bindings.menus.occlusionTop,
  });
  initialization.session = text.session;
  const entry = new TextEntryHandoff({
    store: options.model.store,
    navigation: bindings.navigation,
    ownerWindow: options.container.ownerDocument.defaultView!,
    scheduler: options.workScheduler,
    edit: (id, position) => text.session.edit(id, position),
    coordinates: () => text.session.inputCoordinates,
  });
  initialization.entry = entry;
  const { handleInput, hover } = createTextGeometryInput(options, bindings, text.session);
  Object.assign(initialization, { handleInput, hover });
  configureTextEditingMenu(options, bindings, text.session);
  return {
    styles,
    ...text,
    handleInput,
    activateElement: (id: string) =>
      activateTextElement(id, options, bindings, text.session, entry),
    releaseInput: () => {
      hover.dispose();
      handleInput.dispose();
      entry.dispose();
      text.releaseInput();
    },
    pointerDown: (event: PointerEvent) =>
      routeTextPointerDown(event, text.session, handleInput, entry),
  };
}

function activateTextElement(
  id: string,
  options: Pick<ActiveEditorControllerOptions, "model">,
  bindings: Pick<ControllerTextBindings, "isEnabled" | "selection">,
  session: ActiveTextSession,
  entry: TextEntryHandoff,
): void {
  if (!bindings.isEnabled() || session.active) {
    return;
  }
  const selection = bindings.selection();
  if (selection.size !== 1 || !selection.has(id)) {
    return;
  }
  const element = options.model.store.get(id)?.element;
  if (element?.kind === "text") {
    entry.activate(id, element.source.length);
  }
}

function routeTextPointerDown(
  event: PointerEvent,
  session: ActiveTextSession,
  handleInput: TextHandleInput,
  entry: TextEntryHandoff,
): boolean {
  if (!session.active && !entry.pending) {
    return false;
  }
  if (handleInput.pointerDown(event)) {
    return true;
  }
  if (entry.claim(event)) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  if (!session.active) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  void session.finish();
  return true;
}

function createTextGeometryInput(
  options: ActiveEditorControllerOptions,
  bindings: ControllerTextBindings,
  session: ActiveTextSession,
) {
  const shared = {
    handles: bindings.handles,
    navigation: bindings.navigation,
    ownerWindow: options.container.ownerDocument.defaultView!,
    scheduler: options.workScheduler,
  };
  return {
    handleInput: new TextHandleInput({
      ...shared,
      session,
      coordinates: () => session.inputCoordinates,
      pointer: bindings.pointer,
      captures: bindings.captures,
    }),
    hover: new TextHandleHover({
      ...shared,
      document: options.renderer.textDocument,
      active: () => session.active && bindings.isEnabled(),
      coordinates: () => session.inputCoordinates,
    }),
  };
}

function configureTextEditingMenu(
  options: Pick<ActiveEditorControllerOptions, "model">,
  bindings: ControllerTextBindings,
  session: ActiveTextSession,
): void {
  bindings.menus.configureTextEditing({
    focusTarget: () => session.inputElement,
    onOcclusionChanged: (top) => {
      if (top === undefined) {
        session.reserveSourceBottom();
      }
      session.requestCaretReveal();
    },
    selectedId: () => {
      if (!bindings.isEnabled()) {
        return undefined;
      }
      const selection = bindings.selection();
      if (selection.size !== 1) {
        return undefined;
      }
      const id = selection.values().next().value;
      return id !== undefined && options.model.store.get(id)?.element.kind === "text"
        ? id
        : undefined;
    },
    onEdit: (id) => {
      void session.edit(id);
    },
  });
}

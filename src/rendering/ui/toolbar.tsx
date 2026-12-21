import {
  type ActiveShapeIconState,
  DRAWING_TOOL_ICON_IDS,
  SHAPE_ICON_IDS,
  activeShapeIconId,
  selectionAreaIconId,
} from "./icon-ids";
import { AnimatePresence, motion } from "motion/react";
import type {
  FlyoutId,
  ToolId,
  ToolbarAction,
  ToolbarButtonDefinition,
  ToolbarState,
} from "./toolbar-types";
import type { FocusEvent, KeyboardEvent as ReactKeyboardEvent, Ref } from "react";
import type { MessageKey, Translator } from "../../domain/localization";
import { ToolbarIconButton, type ToolbarIconButtonProps } from "./toolbar-button";
import { nextToolbarIndex, resolveToolbarFocusRecovery } from "./toolbar-focus";

import {
  toolbarLayoutOnlyTransition,
  toolbarLayoutTransition,
  toolbarMotionContext,
} from "./toolbar-motion";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from "react";
import type { SelectionAreaV1 } from "../../domain/settings/types";
import type { ShapeId } from "./toolbar-types";
import { TRANSITION_DURATIONS } from "../motion/transitions";
import type { ToolbarStyleIconState } from "./style-icon";
import { useEditorLocalization } from "./localization";
import { useToolbarPresenceOrder } from "./toolbar-presence";

type ToolbarButtonMap = Map<ToolbarAction, HTMLButtonElement>;
type ToolbarButtonMessage = Omit<ToolbarButtonDefinition, "label"> & { readonly label: MessageKey };

const PRIMARY_BUTTONS: readonly ToolbarButtonMessage[] = [
  { action: "finger-drawing", icon: "hand", label: "editor.action.finger-drawing" },
  { action: "undo", icon: "undo-2", label: "editor.action.undo" },
  { action: "redo", icon: "redo-2", label: "editor.action.redo" },
  { action: "select", icon: "mouse-pointer-2", label: "editor.action.select" },
  { action: "eraser", icon: "eraser", label: "editor.action.eraser" },
  { action: "draw", icon: DRAWING_TOOL_ICON_IDS.draw, label: "editor.action.draw" },
  {
    action: "highlighter",
    icon: DRAWING_TOOL_ICON_IDS.highlighter,
    label: "editor.action.highlighter",
  },
  {
    action: "straight-highlighter",
    icon: DRAWING_TOOL_ICON_IDS["straight-highlighter"],
    label: "editor.action.straight-highlighter",
  },
  { action: "text", icon: "type", label: "editor.action.text" },
  { action: "image", icon: "image", label: "editor.action.image" },
  { action: "shape", icon: SHAPE_ICON_IDS.line, label: "editor.action.shape" },
  { action: "shape-picker", icon: "shapes", label: "editor.action.shape-picker" },
  { action: "style", icon: "palette", label: "editor.action.style" },
  { action: "lock", icon: "lock", label: "editor.action.lock" },
  { action: "overflow", icon: "more-vertical", label: "editor.action.overflow" },
];

const CONTEXT_BUTTONS: readonly ToolbarButtonMessage[] = [
  { action: "paste", icon: "clipboard-paste", label: "editor.action.paste" },
  { action: "copy", icon: "copy", label: "editor.action.copy" },
  { action: "cut", icon: "scissors", label: "editor.action.cut" },
  { action: "delete", icon: "trash-2", label: "editor.action.delete" },
];

const TOOLBAR_BUTTONS: readonly ToolbarButtonDefinition[] = [
  ...PRIMARY_BUTTONS,
  ...CONTEXT_BUTTONS,
];
const toolbarCollapsed = { scale: 0 };
const toolbarExpanded = { scale: 1 };

function buttonPreview(action: ToolbarAction, state: ToolbarState): boolean {
  return (
    state.onboardingContextPreview === true &&
    CONTEXT_BUTTONS.some((button) => button.action === action)
  );
}

function buttonVisible(action: ToolbarAction, state: ToolbarState): boolean {
  if (buttonPreview(action, state)) {
    return true;
  }
  if (action === "finger-drawing") {
    return state.fingerDrawingAvailable;
  }
  if (action === "copy" || action === "cut" || action === "delete") {
    return state.hasSelection;
  }
  if (action === "paste") {
    return state.pasteVisible;
  }
  return true;
}

function toolbarButtonStyle(
  action: ToolbarAction,
  state: ToolbarStyleIconState,
): ToolbarStyleIconState | undefined {
  return action === "style" || (action === "text" && state.text !== undefined) ? state : undefined;
}

function buttonDisabled(action: ToolbarAction, state: ToolbarState): boolean {
  if (buttonPreview(action, state)) {
    return true;
  }
  if (action === "undo") {
    return !state.canUndo;
  }
  if (action === "redo") {
    return !state.canRedo;
  }
  if (action === "cut") {
    return state.canCut === false;
  }
  if (action === "delete") {
    return state.canDelete === false;
  }
  return false;
}

function pressedState(action: ToolbarAction, state: ToolbarState): boolean | undefined {
  if (action === "finger-drawing") {
    return state.fingerDrawingEnabled;
  }
  return isToolId(action) ? state.activeTool === action : undefined;
}

function expandedState(action: ToolbarAction, state: ToolbarState): boolean | undefined {
  const flyout = flyoutForAction(action);
  return flyout === null ? undefined : state.openFlyout === flyout;
}

function flyoutForAction(action: ToolbarAction): FlyoutId | null {
  if (action === "shape-picker") {
    return "shape";
  }
  return action === "background" || action === "overflow" || action === "style" ? action : null;
}

function popupRoleForAction(action: ToolbarAction): "dialog" | "menu" | undefined {
  if (action === "background" || action === "image" || action === "style") {
    return "dialog";
  }
  return flyoutForAction(action) === null ? undefined : "menu";
}

function isToolId(action: ToolbarAction): action is ToolId {
  return (
    action === "select" ||
    action === "eraser" ||
    action === "draw" ||
    action === "text" ||
    action === "highlighter" ||
    action === "straight-highlighter" ||
    action === "shape"
  );
}

interface ToolbarGroupProps {
  readonly contextButtons?: boolean | undefined;
  readonly buttons: readonly ToolbarButtonMessage[];
  readonly className: string;
  readonly fallbackFocus?: (() => void) | undefined;
  readonly label: string;
  readonly onAction: (action: ToolbarAction, trigger: HTMLButtonElement) => void;
  readonly registerButton?: ToolbarIconButtonProps["registerButton"] | undefined;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly resolveButton?: (button: ToolbarButtonMessage, t: Translator) => ToolbarButtonDefinition;
  readonly reverseNavigation?: boolean | undefined;
  readonly state: ToolbarState;
  readonly styleIcon: ToolbarStyleIconState;
  readonly translate: Translator;
}

function useToolbarGroupFocus(
  enabledActions: readonly ToolbarAction[],
  fallbackFocus: (() => void) | undefined,
  reverseNavigation: boolean,
  locking: boolean,
  registerButton: ToolbarGroupProps["registerButton"],
) {
  const activeIndex = useRef(0);
  const buttonElements = useRef<ToolbarButtonMap>(new Map());
  const groupRef = useRef<HTMLDivElement>(null);
  const focusBeforeUpdate = useRef<ToolbarAction | null>(null);
  const previousActions = useRef<readonly ToolbarAction[]>(enabledActions);
  const lastIndex = Math.max(enabledActions.length - 1, 0);
  const setActiveIndex = useCallback(
    (index: number) => {
      activeIndex.current = index;
      for (const [action, button] of buttonElements.current) {
        const tabIndex = !locking && enabledActions[index] === action ? 0 : -1;
        if (button.tabIndex !== tabIndex) {
          button.tabIndex = tabIndex;
        }
      }
    },
    [enabledActions, locking],
  );
  useLayoutEffect(() => {
    const group = groupRef.current;
    const focusedAction = focusBeforeUpdate.current;
    if (focusedAction !== null && !enabledActions.includes(focusedAction)) {
      const recoveredAction = resolveToolbarFocusRecovery(
        previousActions.current,
        enabledActions,
        focusedAction,
      );
      if (recoveredAction !== null) {
        setActiveIndex(enabledActions.indexOf(recoveredAction));
        buttonElements.current.get(recoveredAction)?.focus();
      } else {
        fallbackFocus?.();
      }
    }
    previousActions.current = enabledActions;
    focusBeforeUpdate.current = null;
    setActiveIndex(Math.min(activeIndex.current, lastIndex));
    return () => {
      const activeElement = group?.ownerDocument.activeElement ?? null;
      focusBeforeUpdate.current =
        group !== null && activeElement !== null && group.contains(activeElement)
          ? toolbarActionFromElement(activeElement)
          : null;
    };
  }, [enabledActions, fallbackFocus, lastIndex, setActiveIndex]);
  const handleFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const focusedAction = toolbarActionFromElement(event.target);
      const index = focusedAction === null ? -1 : enabledActions.indexOf(focusedAction);
      if (index >= 0) {
        setActiveIndex(index);
      }
    },
    [enabledActions, setActiveIndex],
  );
  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const nextIndex = nextToolbarIndex(
        resolveToolbarNavigationKey(event.key, reverseNavigation),
        Math.min(activeIndex.current, lastIndex),
        enabledActions.length,
      );
      if (nextIndex === null) {
        return;
      }
      event.preventDefault();
      setActiveIndex(nextIndex);
      const nextAction = enabledActions[nextIndex];
      if (nextAction !== undefined) {
        buttonElements.current.get(nextAction)?.focus();
      }
    },
    [enabledActions, lastIndex, reverseNavigation, setActiveIndex],
  );
  const register = useCallback(
    (action: ToolbarAction, element: HTMLButtonElement | null) => {
      if (element === null) {
        buttonElements.current.delete(action);
      } else {
        buttonElements.current.set(action, element);
      }
      registerButton?.(action, element);
    },
    [registerButton],
  );
  return { groupRef, handleFocus, handleKeyDown, register };
}

function ToolbarGroup(props: ToolbarGroupProps) {
  const { buttons, state, resolveButton = translateButton } = props;
  const visibleButtons = useMemo(
    () => buttons.filter((button) => buttonVisible(button.action, state)),
    [buttons, state],
  );
  const enabledActions = useMemo(
    () =>
      visibleButtons
        .filter((button) => !buttonDisabled(button.action, state))
        .map((button) => button.action),
    [state, visibleButtons],
  );
  const visibleActions = visibleButtons.map((button) => button.action);
  const presenceOrder = useToolbarPresenceOrder(visibleActions);
  const lifecycle = useContext(toolbarMotionContext);
  const { groupRef, handleFocus, handleKeyDown, register } = useToolbarGroupFocus(
    enabledActions,
    props.fallbackFocus,
    props.reverseNavigation === true,
    lifecycle.locking,
    props.registerButton,
  );
  return (
    <motion.div
      layout="position"
      transition={toolbarLayoutOnlyTransition(lifecycle.reduced)}
      aria-label={visibleButtons.length > 0 ? props.label : undefined}
      className={`inkbook-toolbar-group ${props.className}`}
      onFocus={handleFocus}
      onKeyDown={handleKeyDown}
      ref={groupRef}
      role={visibleButtons.length > 0 ? "group" : undefined}
    >
      {/* Only contextual actions animate entry and exit. Other buttons still share layout projection. */}
      <AnimatePresence
        initial={props.contextButtons === true}
        custom={presenceOrder}
        presenceAffectsLayout={props.contextButtons === true}
      >
        {visibleButtons.map((button) => (
          <ToolbarIconButton
            contextButton={props.contextButtons === true}
            confirmation={props.state.actionConfirmation}
            {...resolveButton(button, props.translate)}
            disabled={buttonDisabled(button.action, state)}
            preview={buttonPreview(button.action, props.state)}
            expanded={expandedState(button.action, props.state)}
            key={button.action}
            onAction={props.onAction}
            enterOrder={Math.max(0, presenceOrder.entering.indexOf(button.action))}
            popupRole={popupRoleForAction(button.action)}
            pressed={pressedState(button.action, props.state)}
            registerButton={register}
            renderIcon={props.renderIcon}
            styleIcon={toolbarButtonStyle(button.action, props.styleIcon)}
            tool={isToolId(button.action)}
          />
        ))}
      </AnimatePresence>
    </motion.div>
  );
}

function toolbarActionFromElement(element: Element): ToolbarAction | null {
  const action = element.getAttribute("data-inkbook-action");
  return action !== null && isToolbarAction(action) ? action : null;
}

function isToolbarAction(value: string): value is ToolbarAction {
  return TOOLBAR_BUTTONS.some((definition) => definition.action === value);
}

export interface InkbookToolbarProps {
  readonly compositionRef?: Ref<HTMLDivElement> | undefined;
  readonly layout: "wide" | "scrollable";
  readonly leftHanded?: boolean | undefined;
  readonly onAction: (action: ToolbarAction, trigger: HTMLButtonElement) => void;
  readonly registerButton?: ToolbarIconButtonProps["registerButton"] | undefined;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly selectionArea: SelectionAreaV1;
  readonly selectedShape: ShapeId;
  readonly shapeIcon: ActiveShapeIconState;
  readonly state: ToolbarState;
  readonly styleIcon: ToolbarStyleIconState;
  readonly toolbarRef?: Ref<HTMLDivElement> | undefined;
}

export function InkbookToolbar(props: InkbookToolbarProps) {
  const { t } = useEditorLocalization();
  const lifecycle = useContext(toolbarMotionContext);
  const { locking, preparing, reduced } = lifecycle;
  const toolbarTransition = useMemo(
    () => ({
      layout: toolbarLayoutTransition(reduced),
      type: "tween" as const,
      duration: reduced || preparing ? 0 : TRANSITION_DURATIONS.toolbarEnterExit / 1000,
      ease: locking ? ("easeIn" as const) : ("easeOut" as const),
    }),
    [locking, preparing, reduced],
  );
  const { selectedShape, shapeIcon, selectionArea, registerButton } = props;
  const resolvePrimaryButton = useCallback(
    (button: ToolbarButtonMessage, translate: Translator) =>
      primaryButtonForState(button, selectedShape, shapeIcon, selectionArea, translate),
    [selectedShape, selectionArea, shapeIcon],
  );
  const primaryButtons = useRef(new Map<ToolbarAction, HTMLButtonElement>());
  const registerPrimaryButton = useCallback(
    (action: ToolbarAction, element: HTMLButtonElement | null) => {
      if (element === null) {
        primaryButtons.current.delete(action);
      } else {
        primaryButtons.current.set(action, element);
      }
      registerButton?.(action, element);
    },
    [registerButton],
  );
  const focusContextNeighbor = useCallback(() => {
    const buttons = [...primaryButtons.current.values()];
    if (!props.leftHanded) {
      buttons.reverse();
    }
    buttons.find((button) => !button.disabled)?.focus();
  }, [props.leftHanded]);
  const handedClass = props.leftHanded ? " inkbook-toolbar-left-handed" : "";
  const compositionHandedClass = props.leftHanded ? " inkbook-toolbar-composition-left-handed" : "";
  const className = `inkbook-toolbar inkbook-toolbar-${props.layout}${handedClass}`;
  const compositionClassName = `inkbook-toolbar-composition inkbook-toolbar-composition-${props.layout}${compositionHandedClass}`;

  return (
    <motion.div
      layoutScroll
      inert={lifecycle.locking || lifecycle.preparing}
      aria-hidden={lifecycle.locking || lifecycle.preparing ? "true" : undefined}
      aria-label={t("editor.ui.tools")}
      className={compositionClassName}
      ref={props.compositionRef}
      role="toolbar"
    >
      <div className="inkbook-toolbar-rail">
        <motion.div
          layout
          className={className}
          ref={props.toolbarRef}
          initial={toolbarCollapsed}
          animate={locking || preparing ? toolbarCollapsed : toolbarExpanded}
          transition={toolbarTransition}
        >
          <ToolbarGroup
            buttons={PRIMARY_BUTTONS}
            className="inkbook-toolbar-track"
            label={t("editor.ui.tools-actions")}
            onAction={props.onAction}
            registerButton={registerPrimaryButton}
            renderIcon={props.renderIcon}
            resolveButton={resolvePrimaryButton}
            state={props.state}
            styleIcon={props.styleIcon}
            translate={t}
          />
        </motion.div>
        <ToolbarGroup
          contextButtons
          buttons={CONTEXT_BUTTONS}
          className="inkbook-toolbar-context-actions"
          fallbackFocus={focusContextNeighbor}
          label={t("editor.ui.editing-actions")}
          onAction={props.onAction}
          registerButton={props.registerButton}
          renderIcon={props.renderIcon}
          reverseNavigation={props.leftHanded}
          state={props.state}
          styleIcon={props.styleIcon}
          translate={t}
        />
      </div>
    </motion.div>
  );
}

export function resolveToolbarNavigationKey(key: string, reversed: boolean): string {
  if (!reversed) {
    return key;
  }
  if (key === "ArrowLeft") {
    return "ArrowRight";
  }
  if (key === "ArrowRight") {
    return "ArrowLeft";
  }
  return key;
}

function primaryButtonForState(
  button: ToolbarButtonMessage,
  shape: ShapeId,
  iconState: ActiveShapeIconState,
  selectionArea: SelectionAreaV1,
  t: Translator,
): ToolbarButtonDefinition {
  if (button.action === "select") {
    return {
      action: button.action,
      icon: selectionAreaIconId(selectionArea),
      label: t("editor.ui.select", { area: t(`editor.shape.${selectionArea}`) }),
    };
  }
  if (button.action === "shape") {
    return {
      action: button.action,
      icon: activeShapeIconId(shape, iconState),
      label: t("editor.ui.shape", { shape: t(`editor.shape.${shape}`) }),
    };
  }
  return translateButton(button, t);
}

function translateButton(button: ToolbarButtonMessage, t: Translator): ToolbarButtonDefinition {
  return { action: button.action, icon: button.icon, label: t(button.label) };
}

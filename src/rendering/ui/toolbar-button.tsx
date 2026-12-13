import type { ToolbarAction, ToolbarButtonDefinition, ToolbarState } from "./toolbar-types";
import { ToolbarStyleIcon, type ToolbarStyleIconState } from "./style-icon";
import {
  toolbarButtonFeedback,
  toolbarButtonFeedbackTransition,
} from "../motion/toolbar-button-feedback";
import {
  toolbarLayoutOnlyTransition,
  toolbarLayoutTransition,
  toolbarMotionContext,
} from "./toolbar-motion";
import { useCallback, useContext, useMemo, useRef } from "react";
import { CHROME_TRANSPARENT } from "./chrome-palette";
import type { MouseEvent } from "react";
import { ToolbarActionIcon } from "./toolbar-action-icon";
import type { Translator } from "../../domain/localization";
import { motion } from "motion/react";
import { useEditorLocalization } from "./localization";
import { useToolbarButtonAnimation } from "./toolbar-button-motion";
import { useToolbarOwnerGestures } from "./toolbar-owner-gestures";

export interface ToolbarIconButtonProps {
  readonly contextButton: boolean;
  readonly confirmation: ToolbarState["actionConfirmation"];
  readonly definition: ToolbarButtonDefinition;
  readonly disabled: boolean;
  readonly expanded: boolean | undefined;
  readonly enterOrder: number;
  readonly onAction: (action: ToolbarAction, trigger: HTMLButtonElement) => void;
  readonly popupRole: "dialog" | "menu" | undefined;
  readonly pressed: boolean | undefined;
  readonly preview?: boolean;
  readonly registerButton?:
    ((action: ToolbarAction, element: HTMLButtonElement | null) => void) | undefined;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly styleIcon: ToolbarStyleIconState;
  readonly tool: boolean;
}

export function ToolbarIconButton(props: ToolbarIconButtonProps) {
  const { t } = useEditorLocalization();
  const lifecycle = useContext(toolbarMotionContext);
  const visualDisabled = props.disabled && !props.preview;
  const { action } = props.definition;
  const { onAction, registerButton } = props;
  const setButton = useCallback(
    (element: HTMLButtonElement | null) => {
      registerButton?.(action, element);
    },
    [action, registerButton],
  );
  const { isPresent, controls, variants } = useToolbarButtonAnimation(lifecycle, {
    context: props.contextButton,
    enterOrder: props.enterOrder,
    action,
    disabled: visualDisabled,
    pressed: props.pressed,
  });
  const disabled = props.disabled || props.preview === true || !isPresent || lifecycle.locking;
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!disabled) {
        onAction(action, event.currentTarget);
      }
    },
    [action, disabled, onAction],
  );
  return (
    <motion.button
      animate={controls}
      initial={props.contextButton ? "preparing" : false}
      variants={variants}
      layout="position"
      transition={toolbarLayoutOnlyTransition(lifecycle.reduced)}
      {...(!disabled && lifecycle.foreignWindow !== true ? { whileHover: "hover" } : {})}
      {...(!disabled ? { whileFocus: "focus" } : {})}
      aria-expanded={props.expanded}
      aria-haspopup={props.popupRole}
      aria-label={props.definition.label}
      aria-description={previewDescription(action, props.preview, t)}
      aria-pressed={props.pressed}
      aria-hidden={!isPresent || lifecycle.locking ? "true" : undefined}
      className={
        props.contextButton
          ? "inkbook-toolbar-button inkbook-toolbar-context-button"
          : "inkbook-toolbar-button"
      }
      data-inkbook-action={props.definition.action}
      data-inkbook-tour-preview={props.preview ? "true" : undefined}
      data-inkbook-tool={props.tool ? "true" : undefined}
      data-presence={!isPresent ? "exiting" : undefined}
      disabled={disabled}
      onClick={handleClick}
      ref={setButton}
      tabIndex={-1}
      type="button"
    >
      <ToolbarButtonSurface
        active={props.pressed === true && !props.tool}
        danger={props.definition.action === "delete"}
        disabled={disabled}
      />
      {props.tool && props.pressed === true ? (
        <motion.span
          aria-hidden="true"
          className="inkbook-toolbar-active-indicator"
          layoutId="active-tool-indicator"
          initial={false}
          transition={toolbarLayoutTransition(lifecycle.reduced)}
        />
      ) : null}
      {usesStyleIcon(props.definition.action, props.styleIcon) ? (
        <ToolbarStyleIcon
          state={props.styleIcon}
          textPreview={action === "text"}
          renderIcon={props.renderIcon}
        />
      ) : (
        <ToolbarActionIcon
          confirmation={props.confirmation}
          definition={props.definition}
          renderIcon={props.renderIcon}
        />
      )}
    </motion.button>
  );
}

function usesStyleIcon(action: ToolbarAction, state: ToolbarStyleIconState): boolean {
  return action === "style" || (action === "text" && state.text !== undefined);
}

function previewDescription(
  action: ToolbarAction,
  preview: boolean | undefined,
  t: Translator,
): string | undefined {
  if (!preview) {
    return undefined;
  }
  return t(action === "paste" ? "editor.ui.preview-paste" : "editor.ui.preview-selection");
}

const transparentSurface = {
  "--inkbook-toolbar-background": CHROME_TRANSPARENT,
  "--inkbook-toolbar-border": CHROME_TRANSPARENT,
};
const normalFeedbackTransition = {
  type: "tween" as const,
  ...toolbarButtonFeedbackTransition(false),
};
const reducedFeedbackTransition = {
  type: "tween" as const,
  ...toolbarButtonFeedbackTransition(true),
};

function ToolbarButtonSurface({
  active,
  danger,
  disabled,
}: {
  readonly active: boolean;
  readonly danger: boolean;
  readonly disabled: boolean;
}) {
  const { colors, reduced } = useContext(toolbarMotionContext);
  const surfaceRef = useRef<HTMLSpanElement>(null);
  const { gesture: ownerGesture } = useToolbarOwnerGestures(surfaceRef, disabled);
  const feedback = useMemo(
    () => toolbarButtonFeedback(colors, active, danger),
    [colors, active, danger],
  );
  const animate = useMemo(
    () => ({
      ...feedback.rest,
      ...(ownerGesture === "hover" ? feedback.hover : {}),
      ...(ownerGesture === "press" ? feedback.press : {}),
    }),
    [feedback, ownerGesture],
  );
  const variants = useMemo(() => ({ hover: feedback.hover, focus: feedback.focus }), [feedback]);
  return (
    <motion.span
      aria-hidden="true"
      className="inkbook-toolbar-button-surface"
      ref={surfaceRef}
      initial={transparentSurface}
      animate={animate}
      variants={variants}
      transition={reduced ? reducedFeedbackTransition : normalFeedbackTransition}
    />
  );
}

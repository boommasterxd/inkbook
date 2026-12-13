import { AnimatePresence, motion } from "motion/react";
import type { ToolbarActionConfirmation, ToolbarButtonDefinition } from "./toolbar-types";

import { toolbarLayoutTransition, toolbarMotionContext } from "./toolbar-motion";
import { useContext, useLayoutEffect, useRef } from "react";
import { STANDARD_EASING } from "../motion/transitions";
import { TOOLBAR_ACTION_CONFIRMATION_MS } from "./toolbar-types";

interface ToolbarActionIconProps {
  readonly confirmation: ToolbarActionConfirmation | null | undefined;
  readonly definition: ToolbarButtonDefinition;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
}

const visible = { opacity: 1 };
const hidden = { opacity: 0 };
const glyphVisible = { ...visible, rotate: 0, scale: 1 };
const glyphHidden = { ...hidden, rotate: 0, scale: 1 };
const defaultConfirmation = {
  opacity: [1, 0, 0, 1],
  rotate: [0, -10, -10, 0],
  scale: [1, 0.68, 0.68, 1],
};
const checkConfirmation = {
  opacity: [0, 1, 1, 0],
  rotate: [10, 0, 0, -10],
  scale: [0.68, 1, 1, 0.68],
};
const confirmationTransition = {
  duration: TOOLBAR_ACTION_CONFIRMATION_MS / 1000,
  times: [0, 0.18, 0.72, 1],
  ease: STANDARD_EASING,
};
const immediateConfirmationTransition = { ...confirmationTransition, duration: 0 };

export function ToolbarActionIcon(props: ToolbarActionIconProps) {
  const { reduced } = useContext(toolbarMotionContext);
  if (!isConfirmableAction(props.definition.action)) {
    return (
      <span aria-hidden="true" className="inkbook-toolbar-action-icon">
        <AnimatePresence initial={false} key={reduced ? props.definition.icon : "full"}>
          <ToolbarGlyph
            key={props.definition.icon}
            icon={props.definition.icon}
            reduced={reduced}
            renderIcon={props.renderIcon}
          />
        </AnimatePresence>
      </span>
    );
  }

  const confirmed = props.confirmation?.action === props.definition.action;
  return (
    <ToolbarConfirmationGlyphs
      confirmed={confirmed}
      icon={props.definition.icon}
      key={confirmed ? props.confirmation?.sequence : "idle"}
      reduced={reduced}
      renderIcon={props.renderIcon}
    />
  );
}

function ToolbarConfirmationGlyphs({
  confirmed,
  icon,
  reduced,
  renderIcon,
}: {
  readonly confirmed: boolean;
  readonly icon: string;
  readonly reduced: boolean;
  readonly renderIcon: ToolbarActionIconProps["renderIcon"];
}) {
  const iconRef = useRef<HTMLSpanElement>(null);
  const confirmationRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (iconRef.current !== null) {
      renderIcon(iconRef.current, icon);
    }
  }, [icon, renderIcon]);
  useLayoutEffect(() => {
    if (confirmationRef.current !== null) {
      renderIcon(confirmationRef.current, "check");
    }
  }, [renderIcon]);
  const animateConfirmation = confirmed && !reduced;
  const transition = animateConfirmation ? confirmationTransition : immediateConfirmationTransition;
  const defaultRest = confirmed ? glyphHidden : glyphVisible;
  const checkRest = confirmed ? glyphVisible : glyphHidden;
  return (
    <span
      aria-hidden="true"
      className="inkbook-toolbar-action-icon"
      data-confirmed={confirmed ? "true" : undefined}
    >
      <motion.span
        initial={false}
        animate={animateConfirmation ? defaultConfirmation : defaultRest}
        transition={transition}
        aria-hidden="true"
        className="inkbook-toolbar-icon inkbook-toolbar-action-icon-default"
        ref={iconRef}
      />
      <motion.span
        initial={false}
        animate={animateConfirmation ? checkConfirmation : checkRest}
        transition={transition}
        aria-hidden="true"
        className="inkbook-toolbar-icon inkbook-toolbar-action-icon-confirmation"
        ref={confirmationRef}
      />
    </span>
  );
}

function ToolbarGlyph({
  icon,
  reduced,
  renderIcon,
}: {
  readonly icon: string;
  readonly reduced: boolean;
  readonly renderIcon: ToolbarActionIconProps["renderIcon"];
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) {
      renderIcon(ref.current, icon);
    }
  }, [icon, renderIcon]);
  return (
    <motion.span
      aria-hidden="true"
      className="inkbook-toolbar-icon"
      initial={reduced ? visible : hidden}
      animate={visible}
      exit={hidden}
      ref={ref}
      transition={toolbarLayoutTransition(reduced)}
    />
  );
}

function isConfirmableAction(action: string): boolean {
  return action === "copy" || action === "cut" || action === "paste";
}

import { TOOLBAR_CONTEXT_STAGGER_MS, TRANSITION_DURATIONS } from "../motion/transitions";
import { type ToolbarMotionState, toolbarLayoutTransition } from "./toolbar-motion";
import { useAnimationControls, usePresence, usePresenceData } from "motion/react";
import { useEffect, useMemo } from "react";

import type { ChromeColors } from "./chrome-palette";
import type { ToolbarAction } from "./toolbar-types";
import type { Variants } from "motion/react";

interface ToolbarButtonAnimation {
  readonly context: boolean;
  readonly enterOrder: number;
  readonly action: ToolbarAction;
  readonly disabled: boolean;
  readonly pressed: boolean | undefined;
}

/** Retarget already-retained exits when the presentation changes after removal. */
export function useToolbarButtonAnimation(
  lifecycle: ToolbarMotionState,
  { context, enterOrder, action, disabled, pressed }: ToolbarButtonAnimation,
) {
  const [isPresent, safeToRemove] = usePresence();
  const controls = useAnimationControls();
  const exitOrder = toolbarExitOrder(usePresenceData(), action);
  const { colors, locking, preparing, reduced } = lifecycle;
  const color = toolbarButtonForeground(action, colors, disabled, pressed);
  const variants = useMemo(
    () => toolbarButtonVariants({ context, enterOrder, exitOrder, reduced, disabled, color }),
    [context, enterOrder, exitOrder, reduced, disabled, color],
  );
  const presentDefinition = isPresent ? "visible" : "exit";
  const activeDefinition = preparing ? "preparing" : presentDefinition;
  const definition = locking ? "locked" : activeDefinition;
  useEffect(() => {
    let current = true;
    const complete = (): void => {
      if (current && !isPresent) {
        safeToRemove?.();
      }
    };
    if (reduced || preparing) {
      controls.set(definition);
      if (!preparing) {
        complete();
      }
    } else {
      void controls.start(definition, variants[definition].transition).then(complete);
    }
    return () => {
      current = false;
      controls.stop();
    };
  }, [controls, definition, isPresent, preparing, reduced, safeToRemove, variants]);
  return { isPresent, controls, variants };
}

function toolbarExitOrder(value: unknown, action: ToolbarAction): number {
  if (value === null || typeof value !== "object" || !("exiting" in value)) {
    return 0;
  }
  const { exiting } = value;
  return Array.isArray(exiting) ? Math.max(0, exiting.indexOf(action)) : 0;
}

function toolbarButtonVariants({
  context,
  enterOrder,
  exitOrder,
  reduced,
  disabled,
  color,
}: {
  readonly context: boolean;
  readonly enterOrder: number;
  readonly exitOrder: number;
  readonly reduced: boolean;
  readonly disabled: boolean;
  readonly color: string | undefined;
}) {
  const foreground = color === undefined ? {} : { "--inkbook-toolbar-foreground": color };
  const shown = context
    ? { scale: 1, ...foreground }
    : { scale: 1, ...foreground, opacity: disabled ? 0.48 : 1, width: "44px", flexBasis: "44px" };
  const hidden = context ? { scale: 0 } : { scale: 0.96, opacity: 0 };
  const transition = (exiting: boolean, order = 0) => ({
    ...toolbarLayoutTransition(reduced),
    ...(context
      ? {
          duration: reduced ? 0 : TRANSITION_DURATIONS.conditionalToolbarControl / 1000,
          delay: reduced ? 0 : (order * TOOLBAR_CONTEXT_STAGGER_MS) / 1000,
          ease: exiting ? ("easeIn" as const) : ("easeOut" as const),
        }
      : {}),
  });
  return {
    visible: {
      ...shown,
      transition: {
        ...transition(false, enterOrder),
        "--inkbook-toolbar-foreground": toolbarLayoutTransition(reduced),
      },
    },
    preparing: { ...(context ? hidden : shown), transition: { duration: 0 } },
    locked: { ...(context ? hidden : shown), transition: transition(true) },
    removed: { ...hidden, transition: { duration: 0 } },
    exit: { ...hidden, transition: transition(true, exitOrder) },
  } satisfies Variants;
}

function toolbarButtonForeground(
  action: ToolbarAction,
  colors: ChromeColors | undefined,
  disabled: boolean,
  pressed: boolean | undefined,
): string | undefined {
  if (disabled) {
    return colors?.faint;
  }
  if (action === "delete") {
    return colors?.danger;
  }
  return pressed === true ? colors?.accent : colors?.muted;
}

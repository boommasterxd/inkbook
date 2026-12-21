import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type ChromeColors, createChromePalette, sameChromeColors } from "./chrome-palette";
import { STANDARD_EASING, getTransitionDuration } from "../motion/transitions";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Localization } from "../../domain/localization";
import { useEditorLocalization } from "./localization";

export interface DocumentStatusBarContentProps {
  readonly localization?: Localization | undefined;
  readonly icon: { name: string; viewBox: string } | null;
  readonly label: string;
  readonly motionPreference: "full" | "reduced" | "system";
  readonly paletteRevision: number;
  readonly reduced: boolean;
  readonly renderIcon: (element: HTMLElement, name: string, viewBox: string) => void;
  readonly status: string;
  readonly title: string;
}

const visible = { opacity: 1 };
const hidden = { opacity: 0 };
const statusTransition = {
  duration: getTransitionDuration("styleChange") / 1000,
  ease: STANDARD_EASING,
};
const reducedStatusTransition = { ...statusTransition, duration: 0 };
const spinningIconTransition = {
  color: statusTransition,
  rotate: { duration: 1, ease: "linear" as const, repeat: Infinity },
};
const idleIconTransition = { color: statusTransition, rotate: { duration: 0 } };
const reducedIconTransition = { ...idleIconTransition, color: reducedStatusTransition };

/** React owns the native item's content so Motion can animate natural layout changes. */
export function DocumentStatusBarContent(props: DocumentStatusBarContentProps) {
  const { t } = useEditorLocalization(props.localization);
  const rootRef = useRef<HTMLOutputElement>(null);
  const colors = useStatusColors(rootRef, props.paletteRevision);
  const color = props.status === "failed" ? colors?.danger : colors?.muted;
  const animate = useMemo(() => (color === undefined ? {} : { color }), [color]);
  const style = useMemo(() => ({ color, originX: 1 }), [color]);
  const layoutTransition = props.reduced ? reducedStatusTransition : statusTransition;
  return (
    <MotionConfig reducedMotion={props.reduced ? "always" : "never"}>
      <motion.output
        aria-atomic="true"
        aria-label={t("editor.ui.save-status")}
        aria-live="polite"
        className="inkbook-status-bar"
        animate={animate}
        data-inkbook-motion={props.motionPreference}
        data-save-status={props.status}
        initial={false}
        layout
        style={style}
        ref={rootRef}
        title={props.title}
        transition={layoutTransition}
      >
        <span className="inkbook-status-bar-announcement">{props.label}</span>
        <AnimatePresence
          initial={false}
          key={props.reduced ? props.status : "full"}
          mode="popLayout"
          anchorX="right"
        >
          <motion.span
            aria-hidden="true"
            className="inkbook-status-bar-content"
            data-save-status={props.status}
            key={props.status}
            initial={props.reduced ? visible : hidden}
            animate={visible}
            exit={hidden}
            layout="position"
            layoutAnchor={false}
            transition={layoutTransition}
          >
            <StatusIcon {...props} colors={colors} />
            <span className="inkbook-status-bar-label">{props.label}</span>
          </motion.span>
        </AnimatePresence>
      </motion.output>
    </MotionConfig>
  );
}

function StatusIcon({
  colors,
  icon,
  reduced,
  renderIcon,
  status,
}: DocumentStatusBarContentProps & { readonly colors: ChromeColors | undefined }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [documentVisible, setDocumentVisible] = useState(false);
  const name = icon?.name;
  const viewBox = icon?.viewBox;
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || name === undefined || viewBox === undefined) {
      return undefined;
    }
    renderIcon(element, name, viewBox);
    if (name !== "loader-circle") {
      return undefined;
    }
    const { ownerDocument } = element;
    const updateVisibility = (): void => setDocumentVisible(!ownerDocument.hidden);
    ownerDocument.addEventListener("visibilitychange", updateVisibility);
    updateVisibility();
    return () => ownerDocument.removeEventListener("visibilitychange", updateVisibility);
  }, [name, viewBox, renderIcon]);
  const spinning = name === "loader-circle" && documentVisible && !reduced;
  const color = statusIconColor(status, colors);
  const animate = useMemo(() => {
    const rotate = spinning ? 360 : 0;
    return color === undefined ? { rotate } : { rotate, color };
  }, [color, spinning]);
  const style = useMemo(() => ({ color }), [color]);
  const stillTransition = reduced ? reducedIconTransition : idleIconTransition;
  return icon === null ? null : (
    <motion.span
      animate={animate}
      aria-hidden="true"
      className="inkbook-status-bar-icon"
      style={style}
      ref={ref}
      transition={spinning ? spinningIconTransition : stillTransition}
    />
  );
}

function statusIconColor(status: string, colors: ChromeColors | undefined): string | undefined {
  if (status === "saved") {
    return colors?.accent;
  }
  if (status === "failed") {
    return colors?.danger;
  }
  return colors?.muted;
}

function useStatusColors(
  ref: { readonly current: HTMLElement | null },
  revision: number,
): ChromeColors | undefined {
  const [colors, setColors] = useState<ChromeColors>();
  const refresh = useRef<{ update: () => void; revision?: number } | null>(null);
  useLayoutEffect(() => {
    if (ref.current === null) {
      return undefined;
    }
    const element = ref.current;
    const palette = createChromePalette(element);
    const update = (): void => {
      const next = palette.read();
      setColors((previous) => (sameChromeColors(previous, next) ? previous : next));
    };
    refresh.current = { update };
    const observer = new element.ownerDocument.defaultView!.MutationObserver(update);
    for (const target of [element.ownerDocument.documentElement, element.ownerDocument.body]) {
      observer.observe(target, { attributes: true, attributeFilter: ["class", "style"] });
    }
    return () => {
      refresh.current = null;
      observer.disconnect();
      palette.dispose();
    };
  }, [ref]);
  useLayoutEffect(() => {
    const palette = refresh.current;
    if (palette !== null && palette.revision !== revision) {
      palette.revision = revision;
      palette.update();
    }
  }, [revision]);
  return colors;
}

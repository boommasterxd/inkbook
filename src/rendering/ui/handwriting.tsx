import { MOTION_TOKENS, getMotionDuration } from "../motion/transitions";
import { useLayoutEffect, useMemo, useRef } from "react";
import { animateOwnedElement } from "../motion/element-motion";
import { handwritingDrawing } from "./handwriting-path";
import { motion } from "motion/react";

const unwritten = { pathLength: 0, opacity: 0 };
const written = { pathLength: 1, opacity: 1 };

/** Decorative lettering: the caller supplies the equivalent accessible text. Times are milliseconds. */
export function Handwriting({
  text,
  delay = 0,
  duration = MOTION_TOKENS.surface * 4,
  reduced = false,
  className,
  foreignWindow = false,
}: {
  readonly text: string;
  readonly delay?: number;
  readonly duration?: number;
  readonly reduced?: boolean;
  readonly className?: string;
  readonly foreignWindow?: boolean | undefined;
}) {
  const Stroke = foreignWindow ? NativeHandwritingStroke : MotionHandwritingStroke;
  const drawing = useMemo(() => handwritingDrawing(text), [text]);
  const writingDuration = getMotionDuration(duration, reduced) / 1000;
  const writingDelay = getMotionDuration(delay, reduced) / 1000;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={className}
      viewBox={`0 0 ${drawing.width} ${drawing.height}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {drawing.strokes.map((stroke) => (
        <Stroke
          key={`${text}:${stroke.id}`}
          path={stroke.path}
          reduced={reduced}
          duration={writingDuration * (stroke.progressEnd - stroke.progressStart)}
          delay={writingDelay + writingDuration * stroke.progressStart}
        />
      ))}
    </svg>
  );
}

interface HandwritingStrokeProps {
  readonly path: string;
  readonly reduced: boolean;
  readonly duration: number;
  readonly delay: number;
}

function MotionHandwritingStroke({ path, reduced, duration, delay }: HandwritingStrokeProps) {
  const transition = useMemo(
    () => ({ duration, delay, ease: "linear" as const }),
    [duration, delay],
  );
  return (
    <motion.path
      d={path}
      initial={reduced ? false : unwritten}
      animate={written}
      transition={transition}
    />
  );
}

function NativeHandwritingStroke({ path, reduced, duration, delay }: HandwritingStrokeProps) {
  const ref = useRef<SVGPathElement>(null);
  const settled = useRef(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return undefined;
    }
    if (reduced || settled.current) {
      settled.current = true;
      element.style.removeProperty("stroke-dashoffset");
      element.style.removeProperty("opacity");
      element.setAttribute("stroke-dashoffset", "0");
      element.setAttribute("opacity", "1");
      return undefined;
    }
    const animation = animateOwnedElement(
      element,
      {
        strokeDashoffset: [1, 0],
        opacity: [0, 1],
      },
      {
        duration,
        delay,
        ease: "linear",
        onComplete: () => {
          settled.current = true;
        },
      },
    );
    return () => animation.stop();
  }, [delay, duration, reduced]);
  return (
    <path
      ref={ref}
      d={path}
      pathLength="1"
      strokeDasharray="1 1"
      strokeDashoffset={reduced ? 0 : 1}
      opacity={reduced ? 1 : 0}
    />
  );
}

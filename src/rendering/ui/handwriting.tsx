import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { MOTION_TOKENS } from "../motion/transitions";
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
  underline,
}: {
  readonly text: string;
  readonly delay?: number;
  readonly duration?: number;
  readonly reduced?: boolean;
  readonly className?: string;
  readonly foreignWindow?: boolean | undefined;
  readonly underline?: string;
}) {
  const drawing = useMemo(() => handwritingDrawing(text, underline), [text, underline]);
  // Unmount even the delayed strokes and never replay this invitation on preference changes.
  const [complete, setComplete] = useState(reduced);
  if (reduced && !complete) {
    setComplete(true);
  }
  const AnimatedStroke = foreignWindow ? NativeHandwritingStroke : MotionHandwritingStroke;
  const Stroke = complete ? StaticHandwritingStroke : AnimatedStroke;
  const writingDuration = duration / 1000;
  const writingDelay = delay / 1000;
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
          duration={writingDuration * (stroke.progressEnd - stroke.progressStart)}
          delay={writingDelay + writingDuration * stroke.progressStart}
        />
      ))}
      {drawing.underline && (
        <g className="inkbook-handwriting-underline">
          <Stroke
            key={text}
            path={drawing.underline}
            duration={MOTION_TOKENS.surface / 1000}
            delay={writingDelay + writingDuration}
          />
        </g>
      )}
    </svg>
  );
}

interface HandwritingStrokeProps {
  readonly path: string;
  readonly duration: number;
  readonly delay: number;
}

function StaticHandwritingStroke({ path }: HandwritingStrokeProps) {
  return <path d={path} />;
}

function MotionHandwritingStroke({ path, duration, delay }: HandwritingStrokeProps) {
  const transition = useMemo(
    () => ({ duration, delay, ease: "linear" as const }),
    [duration, delay],
  );
  return <motion.path d={path} initial={unwritten} animate={written} transition={transition} />;
}

function NativeHandwritingStroke({ path, duration, delay }: HandwritingStrokeProps) {
  const ref = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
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
      },
    );
    return () => animation.cancel();
  }, [delay, duration]);
  return (
    <path
      ref={ref}
      d={path}
      pathLength="1"
      strokeDasharray="1 1"
      strokeDashoffset="1"
      opacity="0"
    />
  );
}

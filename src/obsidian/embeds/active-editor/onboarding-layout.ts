export const ONBOARDING_COMPACT_HEIGHT = 400;

export interface OnboardingBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface OnboardingLayoutInput {
  readonly paper: OnboardingBounds;
  readonly target: OnboardingBounds;
  readonly viewport: OnboardingBounds;
  readonly noteHeight: number;
  readonly navigationHeight: number;
  readonly navigationWidth: number;
  readonly title?: OnboardingBounds;
  readonly targetVisible: boolean;
  readonly compact: boolean;
}

export interface OnboardingLayout {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly titleOffset: number;
  readonly navigationLeft: number;
  readonly navigationTop: number;
  readonly arrow: string;
  readonly arrowHead: string;
  readonly visible: boolean;
  readonly navigationVisible: boolean;
  readonly showArrow: boolean;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

/** Below the combined toolbar, compact text and navigation height, use one row. */
export function onboardingNoteFrame(
  paper: OnboardingBounds,
  viewport: OnboardingBounds,
  navigationWidth: number,
) {
  const space = Math.min(paper.width - 40, viewport.width - 32);
  const inset = viewport.height < 168 && space - navigationWidth >= 260 ? navigationWidth + 12 : 0;
  return { width: Math.max(0, Math.min(420, space - inset)), inset };
}

function containsBounds(outer: OnboardingBounds, inner: OnboardingBounds): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.left + inner.width <= outer.left + outer.width &&
    inner.top + inner.height <= outer.top + outer.height
  );
}

function preferredNoteLeft(
  endX: number,
  title: OnboardingBounds,
  limits: { readonly min: number; readonly max: number; readonly width: number },
): number {
  const left = endX - title.left - title.width - 48;
  const right = endX + 48 - title.left;
  const center = (limits.min + limits.max + limits.width) / 2;
  const [preferred, alternate] = endX < center ? [right, left] : [left, right];
  if (preferred >= limits.min && preferred <= limits.max) {
    return preferred;
  }
  return alternate >= limits.min && alternate <= limits.max ? alternate : preferred;
}

/** When the arrow and heading share one line, keep both clear of the captions. */
function compactTitleOffset(title: OnboardingBounds, x: number, width: number): number {
  const right = title.left + title.width;
  const offset =
    x < (title.left + right) / 2 ? Math.max(0, x + 32 - title.left) : Math.min(0, x - 32 - right);
  return clamp(offset, -title.left, width - right);
}

function navigationPlacement(
  paper: OnboardingBounds,
  viewport: OnboardingBounds,
  height: number,
  compact: boolean,
) {
  const top =
    Math.min(viewport.top + viewport.height, paper.top + paper.height) -
    (compact ? 4 : 16) -
    height;
  return {
    left: paper.left + paper.width / 2,
    top,
    noteBottom: height > 0 ? top - (compact ? 4 : 24) : Infinity,
  };
}

/** Leave a straight neck through the entire head, even on a short, wide sweep. */
function arrowPaths(title: OnboardingBounds, x: number, y: number) {
  const direction = x < title.left + title.width / 2 ? 1 : -1;
  const edge = direction > 0 ? title.left : title.left + title.width;
  const clearance = (edge - x) * direction;
  const beside = clearance >= 16;
  const short = title.top - y < 38;
  const startY = short
    ? Math.min(y + 32, title.top + title.height - 2)
    : title.top + title.height / 2;
  const tailY = !beside && !short ? title.top - 8 : startY;
  const rise = tailY - y;
  const reach = beside ? clearance - 9 : 36;
  const tailX = x + direction * Math.min(reach, rise * (short ? 0.86 : 1.24));
  const stem = short ? 10 : 14;
  const shoulder = y + stem;
  const bend = shoulder + (tailY - shoulder) * 0.5;
  const controlX = tailX + (x - tailX) * 0.72;
  const controlY = tailY - (tailY - shoulder) * 0.22;
  const tip = `${x} ${y}`;
  return {
    arrow: `M ${tailX} ${tailY} C ${controlX} ${controlY} ${x} ${bend} ${x} ${shoulder} L ${tip}`,
    arrowHead: arrowHead(tip, short),
  };
}

function arrowHead(tip: string, short: boolean): string {
  const wing = short ? 4 : 5.5;
  const depth = short ? 7 : 9;
  return `M ${tip} l ${-wing} ${depth} M ${tip} l ${wing} ${depth}`;
}

function inlinePointer(x: number, y: number, rowTop: number) {
  const tip = `${x} ${y}`;
  const tail = Math.min(y + 28, rowTop - 3);
  return { arrow: `M ${x} ${tail} L ${tip}`, arrowHead: arrowHead(tip, true) };
}

function targetInsidePaper(
  target: OnboardingBounds,
  paper: OnboardingBounds,
  viewport: OnboardingBounds,
): boolean {
  const center = target.left + target.width / 2;
  return (
    containsBounds(viewport, target) &&
    center >= Math.max(viewport.left, paper.left) + 16 &&
    center <= paper.left + paper.width - 16
  );
}

function guideArrow(
  title: OnboardingBounds,
  tip: { x: number; y: number },
  position: { inline: boolean; rowTop: number; compact: boolean },
  visible: boolean,
) {
  const { x, y } = tip;
  const { inline, rowTop, compact } = position;
  const hidden = { arrow: "", arrowHead: "", showArrow: false };
  if (!visible) {
    return hidden;
  }
  if (inline) {
    return rowTop - y >= 13 ? { ...inlinePointer(x, y, rowTop), showArrow: true } : hidden;
  }
  const beside = x <= title.left - 16 || x >= title.left + title.width + 16;
  const rise = title.top + title.height / 2 - y;
  if ((!beside && title.top - y < 38) || rise < (compact ? 8 : title.height + 32)) {
    return hidden;
  }
  return { ...arrowPaths(title, x, y), showArrow: true };
}

export function layoutOnboardingNote({
  paper,
  target,
  viewport,
  noteHeight,
  navigationHeight,
  navigationWidth,
  title: measuredTitle,
  targetVisible,
  compact,
}: OnboardingLayoutInput): OnboardingLayout {
  const { width, inset } = onboardingNoteFrame(paper, viewport, navigationWidth);
  const inline = inset > 0;
  const viewportRight = viewport.left + viewport.width;
  const viewportBottom = viewport.top + viewport.height;
  const minLeft = Math.max(viewport.left + 16, paper.left + 16);
  const right = Math.min(viewportRight, paper.left + paper.width) - 16;
  const maxLeft = right - width - inset;
  const title = measuredTitle ?? { left: width * 0.08, top: 12, width: width * 0.84, height: 30 };
  const endX = target.left + target.width / 2;
  const preferredLeft = preferredNoteLeft(endX, title, { min: minLeft, max: maxLeft, width });
  const left = clamp(preferredLeft, minLeft, Math.max(minLeft, maxLeft));
  const toolbarBottom = targetVisible ? target.top + target.height : viewport.top;
  const minTop = Math.max(viewport.top, paper.top, toolbarBottom) + (compact ? 6 : 8);
  const navigation = navigationPlacement(paper, viewport, navigationHeight, compact);
  const bottom = Math.min(viewportBottom, paper.top + paper.height);
  const maxTop = (inline ? bottom - 4 : Math.min(bottom - 8, navigation.noteBottom)) - noteHeight;
  const endY = inline ? Math.max(paper.top + 3, toolbarBottom + 6) : minTop + (compact ? 0 : 8);
  const preferredTop = endY + (compact ? 32 : 80);
  const top = inline ? maxTop : clamp(preferredTop, minTop, Math.max(minTop, maxTop));
  const fits = width > 0 && maxLeft >= minLeft;
  const visible = fits && noteHeight >= 0 && maxTop >= minTop;
  const navigationVisible = fits && navigation.top >= minTop;
  const titleOffset =
    compact && !inline && targetVisible ? compactTitleOffset(title, endX - left, width) : 0;
  const heading = { ...title, left: left + title.left + titleOffset, top: top + title.top };
  return {
    left,
    top,
    width,
    titleOffset,
    navigationLeft: inline ? right - navigationWidth / 2 : navigation.left,
    navigationTop: navigation.top,
    ...guideArrow(
      heading,
      { x: endX, y: endY },
      { inline, rowTop: Math.min(top, navigation.top), compact },
      visible && targetVisible && targetInsidePaper(target, paper, viewport),
    ),
    visible,
    navigationVisible,
  };
}

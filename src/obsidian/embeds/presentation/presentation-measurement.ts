export type PresentationMeasurement =
  | {
      readonly availableWidth: number;
      readonly contentWidth: number;
      readonly requiresSettledRead: boolean;
    }
  | undefined;

export function readPresentationMeasurement(
  root: HTMLElement,
  owner: HTMLElement,
  owningWindow: Window,
  observed?: ResizeObserverEntry,
): PresentationMeasurement {
  const ownerWidth = owner.clientWidth;
  if (ownerWidth === 0) {
    return undefined;
  }
  const rootRect = root.getBoundingClientRect();
  const ownerRect = owner.getBoundingClientRect();
  const rootLeft = finiteLayoutValue(rootRect.left);
  const ownerClientRight = finiteLayoutValue(ownerRect.left) + owner.clientLeft + ownerWidth;
  const availableWidth = Math.max(0, ownerClientRight - rootLeft);
  const requiresSettledRead = rootRect.width > availableWidth + 0.5;
  // A height-only zoom already supplies both widths. Verify the current border
  // box before using the observer's content width, and always recheck the owner.
  const width =
    observed?.target === root &&
    observed.borderBoxSize?.[0]?.inlineSize === rootRect.width &&
    observed.contentBoxSize?.[0]?.inlineSize === observed.contentRect.width
      ? observed.contentRect.width
      : readContentBoxWidth(root, owningWindow, rootRect.width);
  const contentWidth = Math.max(0, Math.min(width, availableWidth));
  return { availableWidth, contentWidth, requiresSettledRead };
}

function readContentBoxWidth(element: HTMLElement, owningWindow: Window, width: number): number {
  const style = owningWindow.getComputedStyle(element);
  return (
    width -
    cssPixels(style.borderLeftWidth) -
    cssPixels(style.borderRightWidth) -
    cssPixels(style.paddingLeft) -
    cssPixels(style.paddingRight)
  );
}

function cssPixels(value: string | undefined): number {
  const parsed = Number.parseFloat(value ?? "0");
  return Number.isFinite(parsed) ? parsed : 0;
}

function finiteLayoutValue(value: number | undefined): number {
  return Number.isFinite(value) ? (value ?? 0) : 0;
}

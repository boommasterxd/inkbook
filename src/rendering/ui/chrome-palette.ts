export interface ChromeColors {
  readonly accent: string;
  readonly danger: string;
  readonly faint: string;
  readonly muted: string;
  readonly activeBackground: string;
  readonly activeBorder: string;
  readonly dangerHover: string;
  readonly hover: string;
}

export const CHROME_TRANSPARENT = "rgba(0, 0, 0, 0)";

export function sameChromeColors(
  previous: ChromeColors | undefined,
  next: ChromeColors | undefined,
): boolean {
  if (previous === undefined || next === undefined) {
    return previous === next;
  }
  return (
    previous.accent === next.accent &&
    previous.danger === next.danger &&
    previous.faint === next.faint &&
    previous.muted === next.muted &&
    previous.activeBackground === next.activeBackground &&
    previous.activeBorder === next.activeBorder &&
    previous.dangerHover === next.dangerHover &&
    previous.hover === next.hover
  );
}

function mapChromeColors<Value>(read: (name: keyof ChromeColors) => Value): {
  readonly [Name in keyof ChromeColors]: Value;
} {
  return {
    accent: read("accent"),
    danger: read("danger"),
    faint: read("faint"),
    muted: read("muted"),
    activeBackground: read("activeBackground"),
    activeBorder: read("activeBorder"),
    dangerHover: read("dangerHover"),
    hover: read("hover"),
  };
}

/** Resolve nested host tokens to concrete paint values in the owning document. */
export function createChromePalette(element: HTMLElement) {
  const { ownerDocument } = element;
  const container = ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "span");
  container.hidden = true;
  container.setAttribute("aria-hidden", "true");
  const samples = mapChromeColors((name) => {
    const sample = ownerDocument.createElementNS("http://www.w3.org/1999/xhtml", "span");
    sample.classList.add("inkbook-chrome-color-probe");
    sample.dataset.inkbookChromeColor = name;
    container.append(sample);
    return sample;
  });
  element.append(container);
  const canvas = ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 1;
  let context: CanvasRenderingContext2D | null = null;
  let previous: ChromeColors | undefined;
  let colors: ChromeColors | undefined;
  return {
    read: (): ChromeColors | undefined => {
      const resolved = mapChromeColors(
        (name) => ownerDocument.defaultView!.getComputedStyle(samples[name]).color,
      );
      if (Object.values(resolved).includes("")) {
        return undefined;
      }
      if (sameChromeColors(previous, resolved)) {
        return colors;
      }
      context ??= canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
      if (context === null) {
        throw new Error("Inkbook chrome requires a 2D color context.");
      }
      const paintContext = context;
      colors = mapChromeColors((name) => resolveChromeColor(paintContext, resolved[name]));
      previous = resolved;
      return colors;
    },
    dispose: () => {
      container.remove();
      canvas.width = canvas.height = 0;
      context = null;
      colors = undefined;
      previous = undefined;
    },
  };
}

/** Let the browser convert modern host colors; Motion receives only numeric RGBA. */
function resolveChromeColor(context: CanvasRenderingContext2D, color: string): string {
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  return `rgba(${String(red)}, ${String(green)}, ${String(blue)}, ${String(alpha! / 255)})`;
}

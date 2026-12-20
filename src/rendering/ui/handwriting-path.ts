import { HANDWRITING_GLYPHS } from "./handwriting-glyphs";

export interface HandwritingStroke {
  readonly id: string;
  readonly path: string;
  readonly progressStart: number;
  readonly progressEnd: number;
}

interface HandwritingDrawing {
  readonly width: number;
  readonly height: number;
  readonly strokes: readonly HandwritingStroke[];
  readonly underline?: string;
}

/** Fixed, short onboarding labels only; callers retain the result for their lifetime. */
export function handwritingDrawing(text: string, underline?: string): HandwritingDrawing {
  if (text.length > 120) {
    throw new RangeError("Handwriting labels must not exceed 120 characters");
  }
  const paths: { id: string; path: string; weight: number; lift: number }[] = [];
  const accentIndex = underline ? text.indexOf(underline) : -1;
  const endIndex = accentIndex + (underline?.length ?? 0);
  let accentStart = 0;
  let accentEnd = 0;
  let cursor = 4;
  for (const [index, character] of Array.from(text).entries()) {
    if (index === accentIndex) {
      accentStart = cursor;
    }
    if (character === " ") {
      cursor += 4.3;
      continue;
    }
    const glyph = HANDWRITING_GLYPHS[character];
    if (!glyph) {
      throw new Error(`Unsupported handwriting glyph: ${character}`);
    }
    for (const [part, source] of glyph.paths.entries()) {
      const lift = part === 0 && text[index - 1] === " " ? 18 : 0;
      paths.push({ id: `${index}:${part}`, lift, ...transformStroke(source, cursor, index) });
    }
    cursor += glyph.advance + 0.45;
    if (accentStart > 0 && index + 1 === endIndex) {
      accentEnd = cursor;
    }
  }
  const totalWeight = paths.reduce((total, stroke) => total + stroke.weight + stroke.lift, 0);
  let progress = 0;
  const strokes = paths.map(({ id, path, weight, lift }) => {
    const progressStart = (progress + lift) / totalWeight;
    progress += lift + weight;
    return { id, path, progressStart, progressEnd: progress / totalWeight };
  });
  const drawing = { width: cursor + 5, height: 20, strokes };
  if (accentEnd === 0) {
    return drawing;
  }
  const sweep = accentEnd - accentStart;
  return {
    ...drawing,
    underline: `M${accentStart - 1},16 q${sweep * 0.48},-2.5 ${sweep + 2},-0.8 q2.8,0.5 -${sweep * 0.37},1.6`,
  };
}

function transformStroke(source: string, cursor: number, index: number) {
  const height = 1 + 0.025 * Math.sin(index * 1.83);
  const baseline = Math.sin(index * 1.47) * 0.25;
  let previous: { x: number; y: number } | undefined;
  let weight = 0;
  const path = source.replace(
    /(?<x>-?\d+(?:\.\d+)?),(?<y>-?\d+(?:\.\d+)?)/g,
    (_pair, a: string, b: string) => {
      const y = Number(b);
      const point = { x: cursor + Number(a) + (10 - y) * 0.08, y: 2.5 + y * height + baseline };
      // Control-polygon lengths allocate writing time without sampling the curve.
      if (previous) {
        weight += Math.hypot(point.x - previous.x, point.y - previous.y);
      }
      previous = point;
      return `${Number(point.x.toFixed(3))},${Number(point.y.toFixed(3))}`;
    },
  );
  return { path, weight: Math.max(weight, 0.35) };
}

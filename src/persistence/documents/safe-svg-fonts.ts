import type { FontResourceV2 } from "../../domain/schema/public";

export interface SafeSvgFontFace {
  readonly family: string;
  readonly style: "normal" | "italic";
  readonly weight: number;
  readonly weightRange?: [number, number];
  readonly mimeType: FontResourceV2["mimeType"];
  readonly data: string;
}

export const MAXIMUM_FONT_STYLESHEET_CHARACTERS = 48 * 1024 * 1024;
const FONT_PREFIX =
  /^@font-face\{font-family:"(?<family>inkbook-[a-z][a-z0-9-]{0,95})";font-style:(?<style>normal|italic);font-weight:(?<weight>[1-9]\d{0,3}(?: [1-9]\d{0,3})?);src:url\("data:(?<mime>font\/(?:woff2|woff|ttf|otf));base64,/u;
const FORMATS: Readonly<Record<FontResourceV2["mimeType"], string>> = {
  "font/woff2": "woff2",
  "font/woff": "woff",
  "font/ttf": "truetype",
  "font/otf": "opentype",
};
const SLICE_CHARACTERS = 16 * 1024;

function isFontMimeType(value: string | undefined): value is FontResourceV2["mimeType"] {
  return value !== undefined && Object.prototype.hasOwnProperty.call(FORMATS, value);
}

function readFontPrefix(input: string): {
  readonly family: string;
  readonly style: SafeSvgFontFace["style"];
  readonly weightText: string;
  readonly mimeType: FontResourceV2["mimeType"];
  readonly length: number;
} | null {
  const prefix = FONT_PREFIX.exec(input);
  if (prefix === null) {
    return null;
  }
  const [markup, family, style, weightText, mimeType] = prefix;
  if (
    family === undefined ||
    weightText === undefined ||
    (style !== "normal" && style !== "italic") ||
    !isFontMimeType(mimeType)
  ) {
    return null;
  }
  return { family, style, weightText, mimeType, length: markup.length };
}

/** Observed faces remain provisional until complete stylesheet validation returns true. */
export function* validateFontStylesheetSteps(
  input: string,
  observeFace?: (face: SafeSvgFontFace) => void,
): Generator<void, boolean> {
  if (input.length === 0 || input.length > MAXIMUM_FONT_STYLESHEET_CHARACTERS) {
    return false;
  }
  const faces = new Set<string>();
  let cursor = 0;
  while (cursor < input.length) {
    const prefix = readFontPrefix(input.slice(cursor, cursor + 512));
    if (prefix === null) {
      return false;
    }
    const { family, style, weightText, mimeType } = prefix;
    const weights = weightText.split(" ").map(Number);
    if (
      weights.some((weight) => weight > 1000) ||
      (weights.length === 2 && weights[0]! > weights[1]!)
    ) {
      return false;
    }
    const identity = `${family}:${style}:${weightText}`;
    if (faces.has(identity) || faces.size === 128) {
      return false;
    }
    faces.add(identity);
    const start = cursor + prefix.length;
    const end = yield* findFontDataEndSteps(input, start);
    if (end <= start || (end - start) % 4 !== 0) {
      return false;
    }
    const suffix = `") format("${FORMATS[mimeType]}")}`;
    if (!input.startsWith(suffix, end)) {
      return false;
    }
    if (!(yield* validateBase64Steps(input, start, end))) {
      return false;
    }
    if (observeFace !== undefined) {
      observeFace({
        family: family.slice("inkbook-".length),
        style,
        weight: weights[0]!,
        ...(weights.length === 2
          ? { weightRange: [weights[0]!, weights[1]!] as [number, number] }
          : {}),
        mimeType,
        data: input.slice(start, end),
      });
    }
    cursor = end + suffix.length;
  }
  return true;
}

function* findFontDataEndSteps(input: string, start: number): Generator<void, number> {
  for (let cursor = start; cursor < input.length; cursor += SLICE_CHARACTERS) {
    const quote = input.slice(cursor, cursor + SLICE_CHARACTERS).indexOf('"');
    if (quote >= 0) {
      return cursor + quote;
    }
    yield;
  }
  return -1;
}

function* validateBase64Steps(input: string, start: number, end: number): Generator<void, boolean> {
  let padding;
  if (input[end - 1] === "=") {
    if (input[end - 2] === "=") {
      padding = 2;
    } else {
      padding = 1;
    }
  } else {
    padding = 0;
  }
  for (let offset = start; offset < end - padding; offset += SLICE_CHARACTERS) {
    if (
      !/^[A-Za-z0-9+/]+$/u.test(
        input.slice(offset, Math.min(offset + SLICE_CHARACTERS, end - padding)),
      )
    ) {
      return false;
    }
    yield;
  }
  if (padding === 2 && !/[AQgw]/u.test(input[end - 3]!)) {
    return false;
  }
  return padding !== 1 || /[AEIMQUYcgkosw048]/u.test(input[end - 2]!);
}

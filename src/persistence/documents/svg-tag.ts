const TAG_NAME = /^[A-Za-z][A-Za-z0-9-]*$/u;
const ATTRIBUTE_NAME = /^(?:[A-Za-z][A-Za-z0-9-]*|xml:space)$/u;

interface ParsedTag {
  readonly attributes: ReadonlyMap<string, string>;
  readonly name: string;
  readonly next: number;
  readonly selfClosing: boolean;
}

function isWhitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\r" || character === "\n";
}

/** Scan the ASCII name once. The complete name still goes through the tag or attribute rule. */
function isNameCode(code: number): boolean {
  return (
    code === 45 ||
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

export function skipWhitespace(input: string, start: number): number {
  let cursor = start;
  while (cursor < input.length && isWhitespace(input[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

function parseQuotedValue(input: string, start: number): { next: number; value: string } | null {
  if (input[start] !== '"') {
    return null;
  }
  const end = input.indexOf('"', start + 1);
  if (end < 0) {
    return null;
  }
  const value = input.slice(start + 1, end);
  return value.includes("<") || value.includes("&") ? null : { next: end + 1, value };
}

const PATH_DATA = "<path d=";
const PATH_FILL = " fill=";
const ROUND_STROKE = ' fill="none" stroke=';
const STROKE_WIDTH = " stroke-width=";
const ROUND_END = ' stroke-linecap="round" stroke-linejoin="round"/>';

type PaintedPath =
  | { readonly d: string; readonly fill: string }
  | { readonly d: string; readonly fill: "none"; readonly stroke: string; readonly width: string };

/** Match only the writer's two common path forms, with the same quoting rules as generic tags. */
export function parsePaintedPathTag(input: string): PaintedPath | undefined {
  if (!input.startsWith(PATH_DATA)) {
    return undefined;
  }
  const data = parseQuotedValue(input, PATH_DATA.length);
  if (!data || !input.startsWith(PATH_FILL, data.next)) {
    return undefined;
  }
  if (input.startsWith(ROUND_STROKE, data.next)) {
    const color = parseQuotedValue(input, data.next + ROUND_STROKE.length);
    if (!color || !input.startsWith(STROKE_WIDTH, color.next)) {
      return undefined;
    }
    const width = parseQuotedValue(input, color.next + STROKE_WIDTH.length);
    if (!width || width.next + ROUND_END.length !== input.length || !input.endsWith(ROUND_END)) {
      return undefined;
    }
    return { d: data.value, fill: "none", stroke: color.value, width: width.value };
  }
  const fill = parseQuotedValue(input, data.next + PATH_FILL.length);
  if (!fill || fill.next + 2 !== input.length || !input.endsWith("/>")) {
    return undefined;
  }
  return { d: data.value, fill: fill.value };
}

export function parseOpeningTag(input: string, start: number): ParsedTag | null {
  if (input[start] !== "<" || input[start + 1] === "/") {
    return null;
  }
  let cursor = start + 1;
  const nameStart = cursor;
  while (cursor < input.length && isNameCode(input.charCodeAt(cursor))) {
    cursor += 1;
  }
  const name = input.slice(nameStart, cursor);
  if (!TAG_NAME.test(name)) {
    return null;
  }
  const attributes = new Map<string, string>();
  while (cursor < input.length) {
    const beforeWhitespace = cursor;
    cursor = skipWhitespace(input, cursor);
    if (input.startsWith("/>", cursor)) {
      return { attributes, name, next: cursor + 2, selfClosing: true };
    }
    if (input[cursor] === ">") {
      return { attributes, name, next: cursor + 1, selfClosing: false };
    }
    if (cursor === beforeWhitespace) {
      return null;
    }
    const attributeStart = cursor;
    while (
      cursor < input.length &&
      (isNameCode(input.charCodeAt(cursor)) || input[cursor] === ":")
    ) {
      cursor += 1;
    }
    const attribute = input.slice(attributeStart, cursor);
    if (!ATTRIBUTE_NAME.test(attribute) || attributes.has(attribute)) {
      return null;
    }
    cursor = skipWhitespace(input, cursor);
    if (input[cursor] !== "=") {
      return null;
    }
    cursor = skipWhitespace(input, cursor + 1);
    const quoted = parseQuotedValue(input, cursor);
    if (quoted === null) {
      return null;
    }
    attributes.set(attribute, quoted.value);
    cursor = quoted.next;
  }
  return null;
}

export function hasExactAttributes(
  attributes: ReadonlyMap<string, string>,
  expected: Readonly<Record<string, string>>,
): boolean {
  return (
    attributes.size === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => attributes.get(key) === value)
  );
}

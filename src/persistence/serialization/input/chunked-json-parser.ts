import {
  ChunkedJsonBudget,
  positiveSafeInteger,
  validateChunkedJsonLimits,
} from "./chunked-json-parser-limits";
import { ChunkedJsonCancelledError, ChunkedJsonParseError } from "./chunked-json-errors";
import { JsonContainerScanError, scanJsonContainerWidths } from "./json-container-width";
import { BoundedJsonStringBuilder } from "./bounded-json-string-builder";
import type { ChunkedJsonLimits } from "./chunked-json-limits";
import type { ParsedJsonProof } from "../../../domain/schema/parsed-json-proof";
import { writeJsonField } from "../../../domain/schema/json-field";
export { ChunkedJsonCancelledError, ChunkedJsonParseError } from "./chunked-json-errors";

const DEFAULT_BATCH_CHARACTERS = 64 * 1024;
const MAX_CACHED_STRINGS = 128;
const MAX_CACHED_STRING_LENGTH = 64;

export interface ChunkedJsonParseOptions {
  readonly batchCharacters?: number;
  readonly checkpoint?: () => Promise<void> | undefined;
  readonly limits: ChunkedJsonLimits;
  readonly signal?: AbortSignal;
}

type ArrayState = "comma-or-end" | "value" | "value-or-end";
type ObjectState = "colon" | "comma-or-end" | "key" | "key-or-end" | "value";

interface ArrayFrame {
  entries: number;
  readonly kind: "array";
  readonly value: unknown[];
  state: ArrayState;
}

interface ObjectFrame {
  entries: number;
  readonly kind: "object";
  readonly value: Record<string, unknown>;
  pendingKey: string | null;
  state: ObjectState;
}

type Frame = ArrayFrame | ObjectFrame;

type ParseAction = "done" | "key" | "next" | "value";

/**
 * Parses standard JSON while yielding after bounded input batches. Duplicate object keys are
 * rejected so untrusted metadata cannot rely on JSON.parse's otherwise implicit last-write rule.
 */
export function parseChunkedJson(
  input: string,
  options: ChunkedJsonParseOptions,
): Promise<unknown> {
  return new ChunkedJsonParser(input, options).parse();
}

export async function parseChunkedJsonWithProof(
  input: string,
  options: ChunkedJsonParseOptions,
): Promise<{ readonly value: unknown; readonly proof: ParsedJsonProof }> {
  const parser = new ChunkedJsonParser(input, options);
  const value = await parser.parse();
  return { value, proof: parser.proof(value) };
}

class ChunkedJsonParser {
  readonly #batchCharacters: number;
  readonly #checkpoint: (() => Promise<void> | undefined) | undefined;
  readonly #input: string;
  readonly #budget: ChunkedJsonBudget;
  readonly #signal: AbortSignal | undefined;
  readonly #stack: Frame[] = [];
  readonly #strings = new Map<string, string>();
  readonly #stringBuilder: BoundedJsonStringBuilder;
  #nextCheckpoint: number;
  #position = 0;
  #root: unknown;
  #rootAssigned = false;

  public constructor(input: string, options: ChunkedJsonParseOptions) {
    this.#input = input;
    this.#batchCharacters = positiveSafeInteger(
      options.batchCharacters ?? DEFAULT_BATCH_CHARACTERS,
      "batchCharacters",
    );
    this.#nextCheckpoint = this.#batchCharacters;
    this.#checkpoint = options.checkpoint;
    this.#budget = new ChunkedJsonBudget(validateChunkedJsonLimits(options.limits));
    this.#signal = options.signal;
    this.#stringBuilder = new BoundedJsonStringBuilder(
      this.#budget.limits.maximumStringScratchCharacters,
    );
  }

  public async parse(): Promise<unknown> {
    this.#throwIfCancelled();
    const steps = this.#parseSteps();
    let step = steps.next();
    while (!step.done) {
      const pending = this.#checkpoint?.();
      if (pending !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        await pending;
      }
      this.#throwIfCancelled();
      step = steps.next();
    }
    return step.value;
  }

  public proof(value: unknown): ParsedJsonProof {
    return this.#budget.proof(value);
  }

  *#parseSteps(): Generator<void, unknown> {
    yield* this.#preflightContainerWidths();
    while (true) {
      if (this.#position >= this.#nextCheckpoint) {
        yield* this.#checkpointsAfterAdvance();
      }
      if (isWhitespace(this.#peek())) {
        this.#skipWhitespace();
        continue;
      }
      const frame = this.#stack[this.#stack.length - 1];
      const action = this.#advance(frame);
      if (action === "done") {
        return this.#finish();
      }
      if (action === "key" && frame?.kind === "object") {
        this.#acceptKey(frame, this.#plainString() ?? (yield* this.#readString()));
      } else if (action === "value") {
        this.#budget.countNode(this.#position);
        const character = this.#peek();
        if (character === '"') {
          this.#accept(frame, this.#plainString() ?? (yield* this.#readString()));
        } else if (character === "-" || isDigit(character)) {
          this.#accept(frame, yield* this.#readNumber());
        } else {
          this.#readStructuralValue(frame, character);
        }
      }
    }
  }

  #advance(frame: Frame | undefined): ParseAction {
    if (frame === undefined) {
      return this.#rootAssigned ? "done" : "value";
    }
    return frame.kind === "array" ? this.#advanceArray(frame) : this.#advanceObject(frame);
  }

  #advanceArray(frame: ArrayFrame): ParseAction {
    if (frame.state === "value-or-end" && this.#peek() === "]") {
      return this.#closeContainer();
    }
    if (frame.state === "value" || frame.state === "value-or-end") {
      frame.entries = this.#budget.reserveContainerEntry(frame.entries, this.#position);
      return "value";
    }
    if (this.#peek() === "]") {
      return this.#closeContainer();
    }
    this.#expect(",");
    frame.state = "value";
    return "next";
  }

  #advanceObject(frame: ObjectFrame): ParseAction {
    if (frame.state === "key-or-end" && this.#peek() === "}") {
      return this.#closeContainer();
    }
    if (frame.state === "key" || frame.state === "key-or-end") {
      frame.entries = this.#budget.reserveContainerEntry(frame.entries, this.#position);
      if (this.#peek() !== '"') {
        this.#invalid("Expected an object property name");
      }
      return "key";
    }
    if (frame.state === "colon") {
      this.#expect(":");
      frame.state = "value";
      return "next";
    }
    if (frame.state === "value") {
      return "value";
    }
    if (this.#peek() === "}") {
      return this.#closeContainer();
    }
    this.#expect(",");
    frame.state = "key";
    return "next";
  }

  #acceptKey(frame: ObjectFrame, key: string): void {
    // Every preceding key already owns a data property, including "__proto__".
    if (Object.prototype.hasOwnProperty.call(frame.value, key)) {
      throw new ChunkedJsonParseError("duplicate-key", this.#position, "Duplicate object key");
    }
    frame.pendingKey = key;
    frame.state = "colon";
  }

  #accept(frame: Frame | undefined, value: unknown): void {
    if (frame === undefined) {
      this.#root = value;
      this.#rootAssigned = true;
      return;
    }
    frame.state = "comma-or-end";
    if (frame.kind === "array") {
      frame.value.push(value);
      return;
    }
    writeJsonField(frame.value, frame.pendingKey!, value);
    frame.pendingKey = null;
  }

  #readStructuralValue(frame: Frame | undefined, character: string): void {
    if (character === "{" || character === "[") {
      this.#budget.checkDepth(this.#stack.length + 1, this.#position);
      this.#position += 1;
      const child: Frame =
        character === "["
          ? { entries: 0, kind: "array", state: "value-or-end", value: [] }
          : { entries: 0, kind: "object", pendingKey: null, state: "key-or-end", value: {} };
      this.#accept(frame, child.value);
      this.#stack.push(child);
      return;
    }
    if (character === "t") {
      return this.#accept(frame, this.#readLiteral("true", true));
    }
    if (character === "f") {
      return this.#accept(frame, this.#readLiteral("false", false));
    }
    if (character === "n") {
      return this.#accept(frame, this.#readLiteral("null", null));
    }
    return this.#invalid("Expected a JSON value");
  }

  #closeContainer(): "next" {
    this.#position += 1;
    this.#stack.pop();
    return "next";
  }

  #readLiteral(token: string, value: boolean | null): boolean | null {
    if (!this.#input.startsWith(token, this.#position)) {
      this.#invalid(`Invalid ${token} literal`);
    }
    this.#position += token.length;
    this.#budget.addOutputCharacters(token.length, this.#position);
    return value;
  }

  *#readNumber(): Generator<void, number> {
    const start = this.#position;
    if (this.#peek() === "-") {
      this.#position += 1;
    }
    if (this.#peek() === "0") {
      this.#position += 1;
    } else {
      if (!isNonZeroDigit(this.#peek())) {
        this.#invalid("Invalid number");
      }
      while (this.#consumeDigitsToCheckpoint()) {
        yield* this.#checkpointsAfterAdvance();
      }
    }
    if (this.#peek() === ".") {
      this.#position += 1;
      if (!isDigit(this.#peek())) {
        this.#invalid("Invalid number fraction");
      }
      while (this.#consumeDigitsToCheckpoint()) {
        yield* this.#checkpointsAfterAdvance();
      }
    }
    if (this.#peek() === "e" || this.#peek() === "E") {
      this.#position += 1;
      if (this.#peek() === "+" || this.#peek() === "-") {
        this.#position += 1;
      }
      if (!isDigit(this.#peek())) {
        this.#invalid("Invalid number exponent");
      }
      while (this.#consumeDigitsToCheckpoint()) {
        yield* this.#checkpointsAfterAdvance();
      }
    }
    const token = this.#input.slice(start, this.#position);
    this.#budget.addOutputCharacters(token.length, this.#position);
    if (this.#position >= this.#nextCheckpoint) {
      yield* this.#checkpointsAfterAdvance();
    }
    const value = Number(token);
    this.#budget.observeNumber(value);
    return value;
  }

  /** Plain strings inside one input batch need no resumable escape decoder. */
  #plainString(): string | undefined {
    const start = this.#position + 1;
    const end = this.#findStringRunEnd(start);
    if (end + 1 >= this.#nextCheckpoint || this.#input[end] !== '"') {
      return undefined;
    }
    this.#budget.addOutputCharacters(end - start, start);
    this.#position = end + 1;
    const cacheable = end - start <= MAX_CACHED_STRING_LENGTH;
    if (cacheable) {
      const cached = this.#strings.get(this.#input.slice(start, end));
      if (cached !== undefined) {
        return cached;
      }
    }
    this.#stringBuilder.reset();
    this.#stringBuilder.appendInput(this.#input, start, end);
    const value = this.#stringBuilder.finish();
    if (cacheable && this.#strings.size < MAX_CACHED_STRINGS) {
      // Retain only the independent copy. Source slices may keep the full document alive.
      this.#strings.set(value, value);
    }
    return value;
  }

  *#readString(): Generator<void, string> {
    this.#position += 1;
    this.#stringBuilder.reset();
    while (this.#position < this.#input.length) {
      const character = this.#peek();
      if (character === '"') {
        this.#position += 1;
        yield* this.#checkpointsAfterAdvance();
        return this.#stringBuilder.finish();
      }
      if (character === "\\") {
        this.#stringBuilder.appendCodeUnit(yield* this.#readEscape());
      } else {
        if (character.charCodeAt(0) <= 0x1f) {
          this.#invalid("Unescaped control character in string");
        }
        const start = this.#position;
        const end = this.#findStringRunEnd();
        this.#budget.addOutputCharacters(end - start, this.#position);
        this.#stringBuilder.appendInput(this.#input, start, end);
        this.#position = end;
        yield* this.#checkpointsAfterAdvance();
      }
    }
    return this.#invalid("Unterminated string");
  }

  *#readEscape(): Generator<void, number> {
    this.#position += 1;
    const escape = this.#peek();
    const simple = ESCAPES[escape];
    if (simple !== undefined) {
      this.#position += 1;
      this.#budget.addOutputCharacters(1, this.#position);
      yield* this.#checkpointsAfterAdvance();
      return simple.charCodeAt(0);
    }
    if (escape !== "u") {
      this.#invalid("Invalid string escape");
    }
    const digits = this.#input.slice(this.#position + 1, this.#position + 5);
    if (digits.length !== 4 || !HEX_ESCAPE.test(digits)) {
      this.#invalid("Invalid Unicode escape");
    }
    this.#position += 5;
    this.#budget.addOutputCharacters(1, this.#position);
    yield* this.#checkpointsAfterAdvance();
    return Number.parseInt(digits, 16);
  }

  *#preflightContainerWidths(): Generator<void> {
    try {
      yield* scanJsonContainerWidths(this.#input, {
        batchCharacters: this.#batchCharacters,
        maximumContainerEntries: this.#budget.limits.maximumContainerEntries,
        maximumDepth: this.#budget.limits.maximumDepth,
      });
    } catch (error) {
      if (error instanceof JsonContainerScanError) {
        throw new ChunkedJsonParseError(error.code, error.offset, "JSON container limit exceeded");
      }
      throw error;
    }
  }

  #skipWhitespace(): void {
    const end = Math.min(this.#input.length, this.#nextCheckpoint);
    while (this.#position < end && isWhitespace(this.#peek())) {
      this.#position += 1;
    }
  }

  /** Return true only if this run reached the shared input checkpoint. */
  #consumeDigitsToCheckpoint(): boolean {
    const end = Math.min(this.#input.length, this.#nextCheckpoint);
    while (this.#position < end) {
      const code = this.#input.charCodeAt(this.#position);
      if (code < 48 || code > 57) {
        break;
      }
      this.#position += 1;
    }
    return this.#position >= this.#nextCheckpoint;
  }

  #findStringRunEnd(start = this.#position): number {
    const end = Math.min(this.#input.length, this.#nextCheckpoint);
    let position = start;
    while (position < end) {
      const code = this.#input.charCodeAt(position);
      if (code === 34 || code === 92 || code <= 0x1f) {
        break;
      }
      position += 1;
    }
    return position;
  }

  *#checkpointsAfterAdvance(): Generator<void> {
    if (this.#position < this.#nextCheckpoint) {
      return;
    }
    const checkpointCount =
      Math.floor((this.#position - this.#nextCheckpoint) / this.#batchCharacters) + 1;
    this.#nextCheckpoint += checkpointCount * this.#batchCharacters;
    this.#throwIfCancelled();
    for (let index = 0; index < checkpointCount; index += 1) {
      yield;
    }
  }

  #finish(): unknown {
    if (this.#position !== this.#input.length) {
      this.#invalid("Unexpected trailing input");
    }
    this.#throwIfCancelled();
    return this.#root;
  }

  #expect(character: string): void {
    if (this.#peek() !== character) {
      this.#invalid(`Expected '${character}'`);
    }
    this.#position += 1;
  }

  #peek(): string {
    return this.#input[this.#position] ?? "";
  }

  #invalid(message: string): never {
    throw new ChunkedJsonParseError("invalid-json", this.#position, message);
  }

  #throwIfCancelled(): void {
    if (this.#signal?.aborted === true) {
      throw new ChunkedJsonCancelledError();
    }
  }
}

const ESCAPES: Readonly<Record<string, string>> = Object.freeze({
  '"': '"',
  "/": "/",
  "\\": "\\",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
});

const HEX_ESCAPE = /^[0-9A-Fa-f]{4}$/u;

function isWhitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\n" || character === "\r";
}

function isDigit(character: string): boolean {
  const code = character.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isNonZeroDigit(character: string): boolean {
  return character >= "1" && character <= "9";
}

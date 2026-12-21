import { parseCanonicalSvgDecimal } from "./svg-number";

// Retain capacity for historical strokes with four ribbons per centerline curve.
// Connected contours use less markup, but existing valid files must still open.
const MAXIMUM_PATH_BYTES = 16 * 1024 * 1024;
const MAXIMUM_PATH_COMMANDS = 400_000;
const MAXIMUM_COORDINATE = 1_000_000;
const DEFAULT_BYTES_PER_STEP = 16 * 1024;
const DEFAULT_COMMANDS_PER_STEP = 256;
const DEADLINE_CHECK_BYTES = 256;
const COMMAND_ARITY = {
  A: 7,
  a: 7,
  C: 6,
  H: 1,
  h: 1,
  V: 1,
  v: 1,
  L: 2,
  l: 2,
  M: 2,
  Q: 4,
  q: 4,
  Z: 0,
} as const;

export type PathCommand = keyof typeof COMMAND_ARITY;

function isPathCommand(command: string | undefined): command is PathCommand {
  return command !== undefined && Object.prototype.hasOwnProperty.call(COMMAND_ARITY, command);
}

export interface PathValidationResult {
  readonly commands: number;
  readonly numericTokens: number;
}

export interface PathValidationStepOptions {
  readonly bytesPerStep?: number;
  readonly commandsPerStep?: number;
  readonly deadlineExceeded?: () => boolean;
  /** Values are borrowed until this callback returns; coordinates are in SVG units. */
  readonly observeCommand?: (
    command: PathCommand,
    values: readonly number[],
    startY: number,
    endY: number,
    startX: number,
  ) => void;
}

function isSeparator(character: string): boolean {
  return character === " " || character === "\t" || character === "\r" || character === "\n";
}

function readNumber(
  path: string,
  offset: number,
  allowCompactFraction: boolean,
): { readonly next: number; readonly units: number } | null {
  const negative = path[offset] === "-";
  let cursor = negative ? offset + 1 : offset;
  const integerStart = cursor;
  let digits = 0;
  while (isDigit(path.charCodeAt(cursor))) {
    digits = digits * 10 + (path.charCodeAt(cursor) - 48);
    cursor += 1;
    if (cursor - integerStart > 7) {
      return null;
    }
  }
  if (cursor === integerStart && (!allowCompactFraction || path[cursor] !== ".")) {
    return null;
  }
  if (cursor - integerStart > 1 && path[integerStart] === "0") {
    return null;
  }
  // Carry exact integer thousandths through relative commands and range checks.
  let scale = 1;
  if (path[cursor] === ".") {
    cursor += 1;
    while (isDigit(path.charCodeAt(cursor))) {
      if (scale === 1000) {
        return null;
      }
      digits = digits * 10 + (path.charCodeAt(cursor) - 48);
      scale *= 10;
      cursor += 1;
    }
    if (scale === 1 || path[cursor - 1] === "0") {
      return null;
    }
  }
  if (digits > MAXIMUM_COORDINATE * scale || (negative && digits === 0)) {
    return null;
  }
  return { next: cursor, units: (negative ? -digits : digits) * (1000 / scale) };
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isRelative(command: PathCommand): boolean {
  return (
    command === "q" || command === "a" || command === "l" || command === "h" || command === "v"
  );
}

function validateCommandValues(command: PathCommand, values: readonly number[]): boolean {
  if (command !== "A" && command !== "a") {
    return true;
  }
  const [radiusX, radiusY, rotation, largeArc, sweep] = values;
  return (
    radiusX !== undefined &&
    radiusY !== undefined &&
    radiusX > 0 &&
    radiusY > 0 &&
    rotation === 0 &&
    (largeArc === 0 || largeArc === 1000) &&
    (sweep === 0 || sweep === 1000)
  );
}

/** Yields without accepting partial input whenever a path slice exhausts any configured budget. */
export function* validatePathDataSteps(
  path: string,
  options: PathValidationStepOptions = {},
): Generator<void, PathValidationResult | null> {
  const bytesPerStep = options.bytesPerStep ?? DEFAULT_BYTES_PER_STEP;
  const commandsPerStep = options.commandsPerStep ?? DEFAULT_COMMANDS_PER_STEP;
  if (
    path.length > MAXIMUM_PATH_BYTES ||
    !isPositiveSafeInteger(bytesPerStep) ||
    !isPositiveSafeInteger(commandsPerStep)
  ) {
    return null;
  }
  const validator = new PathValidationMachine(path, bytesPerStep, commandsPerStep, options);
  let step = validator.runSlice();
  while (step === undefined) {
    yield;
    step = validator.runSlice();
  }
  return step;
}

type PathPhase = "command-separators" | "finish-command" | "value-separators";
type AdvanceResult = "continue" | "invalid" | "yield";

class PathValidationMachine {
  readonly #bytesPerStep: number;
  readonly #commandsPerStep: number;
  readonly #deadline: (() => boolean) | undefined;
  readonly #path: string;
  readonly #observeCommand: PathValidationStepOptions["observeCommand"];
  readonly #units: number[] = [];
  readonly #observed: number[] = [];
  #valueCount = 0;
  #arity = 0;
  #relative = false;
  #activeCommand: PathCommand | undefined;
  #previousCommand: PathCommand | undefined;
  #bytes = 0;
  #bytesSinceDeadlineCheck = 0;
  #commands = 0;
  #commandsInStep = 0;
  #commaSeen = false;
  #cursor = 0;
  #numericTokens = 0;
  #phase: PathPhase = "command-separators";
  #subpathOpen = false;
  #currentX = 0;
  #currentY = 0;
  #subpathX = 0;
  #subpathY = 0;

  public constructor(
    path: string,
    bytesPerStep: number,
    commandsPerStep: number,
    options: PathValidationStepOptions,
  ) {
    this.#path = path;
    this.#bytesPerStep = bytesPerStep;
    this.#commandsPerStep = commandsPerStep;
    this.#deadline = options.deadlineExceeded;
    this.#observeCommand = options.observeCommand;
  }

  public runSlice(): PathValidationResult | null | undefined {
    this.#resetBudget();
    while (true) {
      const result =
        this.#phase === "finish-command" ? this.#finishCommand() : this.#advanceSeparators();
      if (result === "yield") {
        return undefined;
      }
      if (result === "invalid") {
        return null;
      }
      if (this.#phase === "command-separators" && this.#cursor === this.#path.length) {
        return this.#complete();
      }
    }
  }

  #advanceSeparators(): AdvanceResult {
    const character = this.#path[this.#cursor];
    if (character === undefined) {
      return this.#phase === "command-separators" ? "continue" : "invalid";
    }
    if (isSeparator(character)) {
      return this.#advanceWhitespace();
    }
    if (character !== ",") {
      return this.#phase === "command-separators" ? this.#advanceCommand() : this.#advanceValue();
    }
    if (this.#commaSeen) {
      return "invalid";
    }
    this.#commaSeen = true;
    this.#cursor += 1;
    return this.#consume(1) ? "yield" : "continue";
  }

  #advanceWhitespace(): AdvanceResult {
    const start = this.#cursor;
    const budget = this.#bytesPerStep - this.#bytes;
    const deadlineBudget =
      this.#deadline === undefined ? budget : DEADLINE_CHECK_BYTES - this.#bytesSinceDeadlineCheck;
    const end = Math.min(this.#path.length, start + budget, start + deadlineBudget);
    // Scan only up to the next checkpoint; padding must never defer cancellation.
    do {
      this.#cursor += 1;
    } while (this.#cursor < end && isSeparator(this.#path[this.#cursor]!));
    return this.#consume(this.#cursor - start) ? "yield" : "continue";
  }

  #advanceCommand(): AdvanceResult {
    // The writer omits repeated relative-line commands only before a negative x.
    // Count every pair as a command, including those without a command byte.
    const implicit = this.#previousCommand === "l" && this.#path[this.#cursor] === "-";
    const command = implicit ? "l" : this.#path[this.#cursor];
    if (!isPathCommand(command) || (this.#commands === 0 && command !== "M")) {
      return "invalid";
    }
    this.#activeCommand = command;
    this.#arity = COMMAND_ARITY[command];
    this.#relative = isRelative(command);
    this.#valueCount = 0;
    this.#commands += 1;
    if (this.#commands > MAXIMUM_PATH_COMMANDS) {
      return "invalid";
    }
    this.#commandsInStep += 1;
    this.#commaSeen = false;
    const commandBytes = implicit ? 0 : 1;
    this.#cursor += commandBytes;
    this.#phase = command === "Z" ? "finish-command" : "value-separators";
    return this.#consume(commandBytes) ? "yield" : "continue";
  }

  #advanceValue(): AdvanceResult {
    const token = readNumber(this.#path, this.#cursor, this.#relative);
    if (token === null) {
      return "invalid";
    }
    this.#units[this.#valueCount] = token.units;
    this.#valueCount += 1;
    this.#numericTokens += 1;
    const bytes = token.next - this.#cursor;
    this.#cursor = token.next;
    this.#commaSeen = false;
    if (this.#valueCount === this.#arity) {
      this.#phase = "finish-command";
    }
    return this.#consume(bytes) ? "yield" : "continue";
  }

  #finishCommand(): AdvanceResult {
    const command = this.#activeCommand!;
    if (!validateCommandValues(command, this.#units)) {
      return "invalid";
    }
    if (command === "M") {
      this.#subpathOpen = true;
    } else if (!this.#subpathOpen) {
      return "invalid";
    }
    if (command === "Z") {
      this.#subpathOpen = false;
    }
    const startY = this.#currentY;
    const startX = this.#currentX;
    if (!this.#updatePosition(command)) {
      return "invalid";
    }
    if (this.#observeCommand !== undefined) {
      for (let index = 0; index < this.#arity; index += 1) {
        this.#observed[index] = this.#units[index]! / 1000;
      }
      this.#observed.length = this.#arity;
      this.#observeCommand(
        command,
        this.#observed,
        startY / 1000,
        this.#currentY / 1000,
        startX / 1000,
      );
    }
    this.#previousCommand = command;
    this.#activeCommand = undefined;
    this.#commaSeen = false;
    this.#phase = "command-separators";
    return "continue";
  }

  #updatePosition(command: PathCommand): boolean {
    if (command === "Z") {
      this.#currentX = this.#subpathX;
      this.#currentY = this.#subpathY;
      return true;
    }
    if (command === "H" || command === "h" || command === "V" || command === "v") {
      return this.#updateAxis(command);
    }
    const units = this.#units;
    const relative = this.#relative;
    const firstCoordinate = command === "a" ? 5 : 0;
    if (relative) {
      for (let index = firstCoordinate; index < this.#arity; index += 2) {
        if (
          Math.abs(this.#currentX + units[index]!) > MAXIMUM_COORDINATE * 1000 ||
          Math.abs(this.#currentY + units[index + 1]!) > MAXIMUM_COORDINATE * 1000
        ) {
          return false;
        }
      }
    }
    this.#currentX = (relative ? this.#currentX : 0) + units[this.#arity - 2]!;
    this.#currentY = (relative ? this.#currentY : 0) + units[this.#arity - 1]!;
    if (command === "M") {
      this.#subpathX = this.#currentX;
      this.#subpathY = this.#currentY;
    }
    return true;
  }

  #updateAxis(command: PathCommand): boolean {
    const horizontal = command === "H" || command === "h";
    const relative = command === "h" || command === "v";
    const origin = horizontal ? this.#currentX : this.#currentY;
    const coordinate = this.#units[0]! + (relative ? origin : 0);
    if (Math.abs(coordinate) > MAXIMUM_COORDINATE * 1000) {
      return false;
    }
    if (horizontal) {
      this.#currentX = coordinate;
    } else {
      this.#currentY = coordinate;
    }
    return true;
  }

  #consume(bytes: number): boolean {
    this.#bytes += bytes;
    this.#bytesSinceDeadlineCheck += bytes;
    if (this.#bytes >= this.#bytesPerStep || this.#commandsInStep >= this.#commandsPerStep) {
      return true;
    }
    if (this.#deadline === undefined || this.#bytesSinceDeadlineCheck < DEADLINE_CHECK_BYTES) {
      return false;
    }
    this.#bytesSinceDeadlineCheck = 0;
    return this.#deadline();
  }

  #complete(): PathValidationResult | null {
    return this.#commaSeen || this.#commands === 0
      ? null
      : { commands: this.#commands, numericTokens: this.#numericTokens };
  }

  #resetBudget(): void {
    this.#bytes = 0;
    this.#bytesSinceDeadlineCheck = 0;
    this.#commandsInStep = 0;
  }
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function validateDashArray(value: string): boolean {
  const tokens = value.trim().split(/[ ,]+/u);
  if (tokens.length === 0 || tokens.length > 8 || tokens.some((token) => token.length === 0)) {
    return false;
  }
  const values = tokens.map((token) => parseCanonicalSvgDecimal(token, 256));
  return values.every((entry) => entry !== null) && values.some((entry) => entry !== 0);
}

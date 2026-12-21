// The built-in accepts an array-like argument list, including a view of the scratch block.
const applyCodeUnits: (
  target: typeof String.fromCharCode,
  receiver: undefined,
  units: Uint16Array,
) => string = Reflect.apply;

/** Builds decoded strings with one fixed UTF-16 scratch block and bounded output fragments. */
export class BoundedJsonStringBuilder {
  readonly #scratch: Uint16Array;
  readonly #fragments: string[] = [];
  #length = 0;

  public constructor(scratchCharacters: number) {
    // Import and clipboard callers may supply a much larger upper bound. Keep
    // each fromCharCode argument list within a single metadata scratch block.
    this.#scratch = new Uint16Array(Math.min(scratchCharacters, 16 * 1024));
  }

  public reset(): void {
    if (this.#fragments.length !== 0) {
      this.#fragments.length = 0;
    }
    this.#length = 0;
  }

  public appendCodeUnit(codeUnit: number): void {
    this.#scratch[this.#length] = codeUnit;
    this.#length += 1;
    if (this.#length === this.#scratch.length) {
      this.#flush();
    }
  }

  public appendInput(input: string, start: number, end: number): void {
    const scratch = this.#scratch;
    for (let position = start; position < end;) {
      const count = Math.min(end - position, scratch.length - this.#length);
      for (let index = 0; index < count; index += 1) {
        scratch[this.#length + index] = input.charCodeAt(position + index);
      }
      this.#length += count;
      position += count;
      if (this.#length === scratch.length) {
        this.#flush();
      }
    }
  }

  public finish(): string {
    if (this.#fragments.length === 0 && this.#length > 0) {
      return this.#takeScratch();
    }
    this.#flush();
    return this.#fragments.join("");
  }

  #flush(): void {
    if (this.#length !== 0) {
      this.#fragments.push(this.#takeScratch());
    }
  }

  #takeScratch(): string {
    // Keep an independent string without spreading the typed array through its iterator.
    const units = this.#scratch.subarray(0, this.#length);
    this.#length = 0;
    return applyCodeUnits(String.fromCharCode, undefined, units);
  }
}

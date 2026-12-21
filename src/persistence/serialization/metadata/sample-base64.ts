const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const ASCII_DIGITS = new Int8Array(128).fill(-1);
for (let index = 0; index < ALPHABET.length; index += 1) {
  ASCII_DIGITS[ALPHABET.charCodeAt(index)] = index;
}
const decoder = new TextDecoder();
const COPY_CHUNK_BYTES = 64 * 1024;

abstract class Base64ChunkWriter {
  #word = 0;
  #bytes = 0;
  readonly #chunk: Uint8Array<ArrayBuffer>;
  #length = 0;

  public constructor(pointCount = 0) {
    // Keep ordinary strokes in one block. All sizes divide the copy checkpoint exactly.
    const capacity = pointCount <= 112 ? 1024 : 4096;
    this.#chunk = new Uint8Array(pointCount <= 24 ? 256 : capacity);
  }

  public append(value: number): void {
    this.#word = (this.#word << 8) | value;
    this.#bytes += 1;
    if (this.#bytes !== 3) {
      return;
    }
    this.#encodeWord(this.#word);
    this.#word = 0;
    this.#bytes = 0;
  }

  protected finishChunks(): void {
    if (this.#bytes === 1) {
      this.#encodeWord(this.#word * 65536, 2);
    } else if (this.#bytes === 2) {
      this.#encodeWord(this.#word * 256, 1);
    }
    this.#flush();
  }

  protected abstract retainChunk(bytes: Uint8Array<ArrayBuffer>): void;

  #encodeWord(word: number, padding = 0): void {
    this.#chunk[this.#length++] = ALPHABET.charCodeAt((word >>> 18) & 63);
    this.#chunk[this.#length++] = ALPHABET.charCodeAt((word >>> 12) & 63);
    this.#chunk[this.#length++] = padding === 2 ? 61 : ALPHABET.charCodeAt((word >>> 6) & 63);
    this.#chunk[this.#length++] = padding > 0 ? 61 : ALPHABET.charCodeAt(word & 63);
    if (this.#length === this.#chunk.length) {
      this.#flush();
    }
  }

  #flush(): void {
    if (this.#length === 0) {
      return;
    }
    const bytes =
      this.#length === this.#chunk.length ? this.#chunk : this.#chunk.subarray(0, this.#length);
    this.retainChunk(bytes);
    this.#length = 0;
  }
}

export class SampleBase64Writer extends Base64ChunkWriter {
  readonly #parts: string[] = [];

  protected retainChunk(bytes: Uint8Array<ArrayBuffer>): void {
    this.#parts.push(decoder.decode(bytes));
  }

  public finish(): string {
    this.finishChunks();
    return this.#parts.join("");
  }
}

/** Retains exact ASCII chunks without converting their bytes through JavaScript strings. */
export class SampleBase64ByteWriter extends Base64ChunkWriter {
  readonly #parts: Uint8Array<ArrayBuffer>[] = [];
  #length = 0;

  protected retainChunk(bytes: Uint8Array<ArrayBuffer>): void {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    this.#parts.push(copy);
    this.#length += copy.byteLength;
  }

  public finish(): Uint8Array<ArrayBuffer> {
    const steps = this.finishSteps();
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    return step.value;
  }

  /** Preserve metadata's byte-copy checkpoints without requiring a task handoff. */
  public *finishSteps(signal?: AbortSignal): Generator<void, Uint8Array<ArrayBuffer>> {
    signal?.throwIfAborted();
    this.finishChunks();
    if (this.#parts.length === 1) {
      return this.#parts[0]!;
    }
    const bytes = new Uint8Array(this.#length);
    let offset = 0;
    let copied = 0;
    for (const part of this.#parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
      copied += part.byteLength;
      if (copied >= COPY_CHUNK_BYTES && offset < bytes.byteLength) {
        yield;
        signal?.throwIfAborted();
        copied = 0;
      }
    }
    return bytes;
  }
}

/** Reads canonical Base64 without allocating a decoded byte buffer. */
export class SampleBase64Reader {
  readonly byteLength: number;
  #position = 0;
  #word = 0;
  #bytes = 0;
  #readBytes = 0;
  readonly #dataEnd: number;

  public constructor(readonly input: string) {
    if (input.length === 0 || input.length % 4 !== 0) {
      this.#invalid();
    }
    let padding;
    if (input.endsWith("==")) {
      padding = 2;
    } else {
      if (input.endsWith("=")) {
        padding = 1;
      } else {
        padding = 0;
      }
    }
    this.#dataEnd = input.length - padding;
    const finalValue = this.#digit(this.#dataEnd - 1);
    if ((padding === 2 && (finalValue & 15) !== 0) || (padding === 1 && (finalValue & 3) !== 0)) {
      this.#invalid();
    }
    this.byteLength = (input.length / 4) * 3 - padding;
  }

  public read(): number {
    if (this.#readBytes >= this.byteLength) {
      this.#invalid();
    }
    if (this.#bytes === 0) {
      this.#readWord();
    }
    this.#bytes -= 1;
    this.#readBytes += 1;
    return (this.#word >>> (this.#bytes * 8)) & 255;
  }

  public get remainingBytes(): number {
    return this.byteLength - this.#readBytes;
  }

  #readWord(): void {
    const position = this.#position;
    this.#word =
      (this.#digit(position) << 18) |
      (this.#digit(position + 1) << 12) |
      (position + 2 < this.#dataEnd ? this.#digit(position + 2) << 6 : 0) |
      (position + 3 < this.#dataEnd ? this.#digit(position + 3) : 0);
    this.#position += 4;
    this.#bytes = 3;
  }

  #digit(position: number): number {
    const digit = ASCII_DIGITS[this.input.charCodeAt(position)];
    return digit !== undefined && digit >= 0 ? digit : this.#invalid();
  }

  #invalid(): never {
    throw new RangeError("Invalid compact stroke Base64.");
  }
}

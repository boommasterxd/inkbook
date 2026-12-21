import {
  FILE_SCHEMA_LIMITS,
  type InkElementV1,
  type InkSnapshotV1,
} from "../../../domain/schema/public";
import {
  canonicalElementFragments,
  canonicalStrokeMetadataFrame,
} from "./canonical-element-fragments";
import { ChunkedSha256 } from "../chunked-output-sha256";
import { bindSnapshotFontResourcesSteps } from "../../fonts/bound-font-resources";
import { closeIterator } from "../../scheduling/close-iterator";
import { encodeStrokeSampleBytesSteps } from "./stroke-sample-codec";
import { metadataPrefix } from "./canonical-metadata";
import { metadataSliceEnd } from "../input/chunked-input-utils";

const encoder = new TextEncoder();
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_ELEMENTS = 20_000;
const MAX_SHARED_SUFFIXES = 32;
const MAX_SUFFIX_CHARACTERS = 512;
const CHUNK_BYTES = 64 * 1024;
const CHECKPOINT_FRAGMENTS = 64;
const COMMA_BYTES = encoder.encode(",");
const SUFFIX_BYTES = encoder.encode("]}");

interface MetadataFragments {
  readonly byteLength: number;
  readonly fragments: readonly Uint8Array<ArrayBuffer>[];
}

interface EncodedElement extends MetadataFragments {
  readonly samples?: {
    readonly points: WeakRef<Extract<InkElementV1, { kind: "stroke" }>["points"]>;
    readonly bytes: Uint8Array<ArrayBuffer>;
  };
}

interface CachedElement extends EncodedElement {
  readonly element: WeakRef<InkElementV1>;
}

type StrokeSuffixes = Map<string, Uint8Array<ArrayBuffer>>;

// Share only exact serialized text within one traversal. Every occurrence pays its full byte cost.
function encodeStrokeSuffix(suffix: string, suffixes: StrokeSuffixes): Uint8Array<ArrayBuffer> {
  const cached = suffixes.get(suffix);
  if (cached !== undefined) {
    return cached;
  }
  const bytes = encoder.encode(suffix);
  if (suffixes.size < MAX_SHARED_SUFFIXES && suffix.length <= MAX_SUFFIX_CHARACTERS) {
    suffixes.set(suffix, bytes);
  }
  return bytes;
}

/** Session-owned canonical bytes; only immutable Store identities may be reused. */
export class CanonicalMetadataCache {
  readonly #elements = new Map<string, CachedElement>();

  public constructor(readonly ownsElement: (element: InkElementV1) => boolean = () => false) {}
  #bytes = 0;
  #released = false;

  public clear(): void {
    this.#released = true;
    this.#elements.clear();
    this.#bytes = 0;
  }

  public async digest(
    snapshot: InkSnapshotV1,
    checkpoint: () => Promise<void> | undefined,
    signal?: AbortSignal,
  ): Promise<string> {
    const bound = consumeMetadataSteps(
      bindSnapshotFontResourcesSteps(snapshot),
      checkpoint,
      signal,
    );
    snapshot = bound instanceof Promise ? await bound : bound;
    const prefix = metadataPrefix(snapshot.revision, snapshot.page, snapshot);
    const fragments: Uint8Array<ArrayBuffer>[] = [];
    const suffixes = new Map<string, Uint8Array<ArrayBuffer>>();
    for (let start = 0; start < prefix.length;) {
      const end = metadataSliceEnd(prefix, start, CHUNK_BYTES);
      fragments.push(encoder.encode(prefix.slice(start, end)));
      start = end;
      if (prefix.length > CHUNK_BYTES) {
        const pending = checkpoint();
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        signal?.throwIfAborted();
      }
    }
    let length = fragments.reduce((total, fragment) => total + fragment.byteLength, 0) + 2;
    let first = true;
    let pendingBytes = 0;
    let pendingElements = 0;
    for (const element of snapshot.elements) {
      signal?.throwIfAborted();
      const resolved = this.#elementBytes(element, checkpoint, suffixes, signal);
      // oxlint-disable-next-line no-await-in-loop -- Charge each resolved element to the remaining metadata budget before encoding the next.
      const encoded = resolved instanceof Promise ? await resolved : resolved;
      if (!first) {
        fragments.push(COMMA_BYTES);
        length += 1;
      }
      first = false;
      fragments.push(...encoded.fragments);
      length += encoded.byteLength;
      if (length > FILE_SCHEMA_LIMITS.metadataBytes) {
        throw new RangeError("Metadata byte limit.");
      }
      pendingBytes += encoded.byteLength;
      pendingElements += 1;
      if (pendingBytes >= CHUNK_BYTES || pendingElements >= CHECKPOINT_FRAGMENTS) {
        const pending = checkpoint();
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        pendingBytes = 0;
        pendingElements = 0;
      }
    }
    if (pendingElements > 0) {
      const pending = checkpoint();
      if (pending !== undefined) {
        await pending;
      }
    }
    fragments.push(SUFFIX_BYTES);
    const output = await copyMetadataBytes(fragments, length, checkpoint, signal);
    return digestBytes(output, checkpoint, signal);
  }

  #elementBytes(
    element: InkElementV1,
    checkpoint: () => Promise<void> | undefined,
    suffixes: StrokeSuffixes,
    signal?: AbortSignal,
  ): MetadataFragments | Promise<MetadataFragments> {
    const cached = this.#elements.get(element.id);
    if (cached !== undefined) {
      this.#elements.delete(element.id);
      if (cached.element.deref() === element && this.ownsElement(element)) {
        this.#elements.set(element.id, cached);
        return cached;
      }
      this.#bytes -= cached.byteLength;
    }
    return consumeMetadataSteps(
      this.#encodeElement(element, cached, suffixes, signal),
      checkpoint,
      signal,
    );
  }

  *#encodeElement(
    element: InkElementV1,
    cached: CachedElement | undefined,
    suffixes: StrokeSuffixes,
    signal?: AbortSignal,
  ): Generator<void, MetadataFragments> {
    const owned = this.ownsElement(element);
    const samples =
      owned && element.kind === "stroke" && cached?.samples?.points.deref() === element.points
        ? cached.samples.bytes
        : undefined;
    let encoded: EncodedElement;
    if (element.kind === "stroke") {
      encoded = yield* this.#strokeBytes(element, samples, suffixes, signal);
    } else {
      const bytes = yield* encodeFragments(canonicalElementFragments(element), signal);
      encoded = { byteLength: bytes.byteLength, fragments: [bytes] };
    }
    signal?.throwIfAborted();
    if (!this.#released && this.ownsElement(element) && encoded.byteLength <= MAX_CACHE_BYTES) {
      this.#retain(element, encoded);
    }
    return encoded;
  }

  *#strokeBytes(
    element: Extract<InkElementV1, { kind: "stroke" }>,
    reusedSamples: Uint8Array<ArrayBuffer> | undefined,
    suffixes: StrokeSuffixes,
    signal?: AbortSignal,
  ): Generator<void, EncodedElement> {
    const { prefix, suffix } = canonicalStrokeMetadataFrame(element);
    const samples = reusedSamples ?? (yield* encodeStrokeSampleBytesSteps(element.points, signal));
    signal?.throwIfAborted();
    const header = encoder.encode(prefix);
    const tail = encodeStrokeSuffix(suffix, suffixes);
    const byteLength = header.byteLength + samples.byteLength + tail.byteLength;
    if (byteLength > FILE_SCHEMA_LIMITS.metadataBytes) {
      throw new RangeError("Metadata byte limit.");
    }
    return {
      byteLength,
      fragments: [header, samples, tail],
      samples: { points: new WeakRef(element.points), bytes: samples },
    };
  }

  #retain(element: InkElementV1, encoded: EncodedElement): void {
    const entry: CachedElement = { ...encoded, element: new WeakRef(element) };
    const size = entry.byteLength;
    const previous = this.#elements.get(element.id);
    if (previous !== undefined) {
      this.#bytes -= previous.byteLength;
      this.#elements.delete(element.id);
    }
    while (this.#bytes + size > MAX_CACHE_BYTES || this.#elements.size >= MAX_CACHE_ELEMENTS) {
      const oldest = this.#elements.keys().next().value!;
      this.#bytes -= this.#elements.get(oldest)!.byteLength;
      this.#elements.delete(oldest);
    }
    this.#elements.set(element.id, entry);
    this.#bytes += size;
  }
}

async function copyMetadataBytes(
  fragments: readonly Uint8Array<ArrayBuffer>[],
  length: number,
  checkpoint: () => Promise<void> | undefined,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const output = new Uint8Array(length);
  let offset = 0;
  let pendingBytes = 0;
  let pendingFragments = 0;
  for (const fragment of fragments) {
    for (let start = 0; start < fragment.byteLength;) {
      signal?.throwIfAborted();
      const end = Math.min(fragment.byteLength, start + CHUNK_BYTES - pendingBytes);
      const chunk =
        start === 0 && end === fragment.byteLength ? fragment : fragment.subarray(start, end);
      output.set(chunk, offset);
      offset += chunk.byteLength;
      start = end;
      pendingBytes += chunk.byteLength;
      pendingFragments += 1;
      if (pendingBytes === CHUNK_BYTES || pendingFragments >= CHECKPOINT_FRAGMENTS) {
        const pending = checkpoint();
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        pendingBytes = 0;
        pendingFragments = 0;
      }
    }
  }
  if (pendingFragments > 0) {
    const pending = checkpoint();
    if (pending !== undefined) {
      await pending;
    }
  }
  return output;
}

function* encodeFragments(
  fragments: Iterable<string>,
  signal?: AbortSignal,
): Generator<void, Uint8Array<ArrayBuffer>> {
  const encoded: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  for (const fragment of fragments) {
    signal?.throwIfAborted();
    if (fragment.length === 0) {
      yield;
      continue;
    }
    for (let start = 0; start < fragment.length;) {
      const end = metadataSliceEnd(fragment, start, CHUNK_BYTES);
      const bytes = encoder.encode(fragment.slice(start, end));
      encoded.push(bytes);
      length += bytes.byteLength;
      if (length > FILE_SCHEMA_LIMITS.metadataBytes) {
        throw new RangeError("Metadata byte limit.");
      }
      start = end;
      yield;
    }
  }
  return yield* joinBytesSteps(encoded, length, signal);
}

function* joinBytesSteps(
  fragments: readonly Uint8Array<ArrayBuffer>[],
  length: number,
  signal?: AbortSignal,
): Generator<void, Uint8Array<ArrayBuffer>> {
  if (fragments.length === 1) {
    return fragments[0]!;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const fragment of fragments) {
    bytes.set(fragment, offset);
    offset += fragment.byteLength;
    signal?.throwIfAborted();
    yield;
  }
  return bytes;
}

async function digestBytes(
  bytes: Uint8Array<ArrayBuffer>,
  checkpoint: () => Promise<void> | undefined,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  if (typeof crypto !== "undefined" && crypto.subtle !== undefined) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      signal?.throwIfAborted();
      if (digest.byteLength === 32) {
        return Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
      }
    } catch {
      signal?.throwIfAborted();
    }
  }
  const hasher = new ChunkedSha256();
  for (let start = 0; start < bytes.byteLength; start += CHUNK_BYTES) {
    signal?.throwIfAborted();
    hasher.update(bytes.subarray(start, start + CHUNK_BYTES));
    const pending = checkpoint();
    if (pending !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
      await pending;
    }
  }
  return hasher.digestHex();
}

/** Keep preparation synchronous until the injected scheduler actually requests a handoff. */
function consumeMetadataSteps<T>(
  steps: Generator<void, T>,
  checkpoint: () => Promise<void> | undefined,
  signal?: AbortSignal,
): T | Promise<T> {
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) {
        return step.value;
      }
      const pending = checkpoint();
      if (pending !== undefined) {
        return resumeMetadataSteps(steps, pending, checkpoint, signal);
      }
    }
  } catch (error) {
    closeIterator(steps);
    throw error;
  }
}

async function resumeMetadataSteps<T>(
  steps: Generator<void, T>,
  pending: Promise<void>,
  checkpoint: () => Promise<void> | undefined,
  signal?: AbortSignal,
): Promise<T> {
  try {
    await pending;
    signal?.throwIfAborted();
    let step = steps.next();
    while (!step.done) {
      const next = checkpoint();
      if (next !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Restore the scheduler budget before advancing the cursor.
        await next;
      }
      signal?.throwIfAborted();
      step = steps.next();
    }
    return step.value;
  } catch (error) {
    closeIterator(steps);
    throw error;
  }
}

import { COMPACT_METADATA_ENCODING, type SnapshotMetadataEncoding } from "./stroke-sample-codec";
import {
  type ChunkedOutputAssemblyOptions,
  type ExactOutputDigest,
  hashExactUtf8Output,
} from "../output/chunked-output-assembler";

import type { InkSnapshotV1, PageV1 } from "../../../domain/schema/public";
import { bindSnapshotFontResources, textFontBindingMode } from "../../fonts/bound-font-resources";
import { canonicalElement, canonicalPage } from "./canonical-snapshot";
import { canonicalFontResource, snapshotTextResources } from "../output/text-fonts";
import { ChunkedSha256 } from "../chunked-output-sha256";
import type { DocumentCodecResult } from "../types";
import type { MigratedSnapshot } from "./document-migration";
import { boundedJsonFragments } from "./bounded-json-fragments";
import { elementSnapshotVersion } from "../../../domain/schema/snapshot-version";
import { metadataSliceEnd } from "../input/chunked-input-utils";
import { serializeCanonicalElementMetadata } from "./canonical-element-fragments";
import { snapshotImageResources } from "../output/image-markup";

const encoder = new TextEncoder();
const HASH_INPUT_CHARACTERS = 64 * 1024;
const COMMA_BYTES = encoder.encode(",");
const METADATA_SUFFIX_BYTES = encoder.encode("]}");

export interface CanonicalMetadataHashOptions extends ChunkedOutputAssemblyOptions {
  readonly digest?: ExactOutputDigest | null;
}

export function canonicalMetadataText(snapshot: InkSnapshotV1): string {
  return [...canonicalMetadataFragments(snapshot)].join("");
}

export function canonicalMetadataSha256(snapshot: InkSnapshotV1): string {
  return hashFragments(canonicalMetadataFragments(snapshot));
}

export function canonicalMetadataFragmentsSha256(
  prefix: string,
  elements: Iterable<string>,
): string {
  return hashFragments(completeMetadataTextFragments(prefix, elements));
}

export async function canonicalMetadataSha256Async(
  prefix: string,
  elementMetadata: Iterable<Uint8Array>,
  totalBytes: number,
  options: CanonicalMetadataHashOptions = {},
): Promise<string> {
  const sliceByteLimit = options.sliceByteLimit ?? HASH_INPUT_CHARACTERS;
  if (!Number.isSafeInteger(sliceByteLimit) || sliceByteLimit <= 0) {
    throw new RangeError("Metadata hash slice byte limit must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) {
    throw new RangeError("Metadata hash byte length must be a non-negative safe integer.");
  }
  const output = new Uint8Array(totalBytes);
  const writer = new CanonicalMetadataWriter(output, sliceByteLimit);
  let bytesSinceCheckpoint = 0;
  for (const fragment of completeMetadataByteFragments(prefix, elementMetadata)) {
    options.signal?.throwIfAborted();
    for (const written of writer.append(fragment)) {
      bytesSinceCheckpoint += written;
      if (options.checkpoint !== undefined && bytesSinceCheckpoint >= sliceByteLimit) {
        const pending = options.checkpoint();
        if (pending !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
          await pending;
        }
        options.signal?.throwIfAborted();
        bytesSinceCheckpoint = 0;
      }
    }
  }
  writer.finish();
  return hashExactUtf8Output(output, options.signal, options.digest, options.checkpoint);
}

function canonicalMetadataMatches(
  input: string,
  snapshot: InkSnapshotV1,
  encoding: SnapshotMetadataEncoding,
  sourceVersion: number,
): boolean {
  let offset = 0;
  for (const fragment of canonicalMetadataFragments(snapshot, encoding, false, sourceVersion)) {
    if (!input.startsWith(fragment, offset)) {
      return false;
    }
    offset += fragment.length;
  }
  return offset === input.length;
}

export function validateCurrentMetadataIntegrity(
  metadataText: string,
  expectedHash: string | null,
  migrated: MigratedSnapshot,
  validation: "canonical" | "safe" = "canonical",
  encoding: SnapshotMetadataEncoding = COMPACT_METADATA_ENCODING,
  actualMetadataHash?: string,
): DocumentCodecResult<undefined> {
  if (migrated.sourceVersion < 1) {
    return { ok: true, value: undefined };
  }
  if (
    validation === "canonical" &&
    !canonicalMetadataMatches(metadataText, migrated.snapshot, encoding, migrated.sourceVersion)
  ) {
    return metadataFailure("invalid-json", "Snapshot metadata is not canonical compact JSON.");
  }
  if (
    expectedHash === null ||
    (actualMetadataHash ?? metadataSha256(metadataText)) !== expectedHash
  ) {
    return metadataFailure("invalid-svg", "Snapshot metadata does not match its envelope hash.");
  }
  return { ok: true, value: undefined };
}

export function metadataSha256(input: string): string {
  const hash = new ChunkedSha256();
  let offset = 0;
  while (offset < input.length) {
    let end = Math.min(offset + HASH_INPUT_CHARACTERS, input.length);
    if (end < input.length && isHighSurrogate(input.charCodeAt(end - 1))) {
      end -= 1;
    }
    hash.update(encoder.encode(input.slice(offset, end)));
    offset = end;
  }
  return hash.digestHex();
}

function hashFragments(fragments: Iterable<string>): string {
  const hash = new ChunkedSha256();
  for (const fragment of fragments) {
    updateHash(hash, fragment);
  }
  return hash.digestHex();
}

export function metadataPrefix(
  revision: number,
  page: PageV1,
  snapshot?: InkSnapshotV1,
  preserveResourceOrder = false,
): string {
  let resources;
  if (snapshot === undefined) {
    resources = {};
  } else {
    if (preserveResourceOrder) {
      resources = { fontResources: snapshot.fontResources?.map(canonicalFontResource) };
    } else {
      resources = snapshotTextResources(snapshot);
    }
  }
  const version =
    snapshot === undefined || snapshot.version === 1
      ? 1
      : elementSnapshotVersion(snapshot.elements);
  const fonts =
    resources.fontResources === undefined
      ? ""
      : `,"fontResources":${[...boundedJsonFragments(resources.fontResources.map(({ data: _data, ...descriptor }) => descriptor))].join("")}`;
  const images =
    snapshot === undefined ? undefined : snapshotImageResources(snapshot, true).imageResources;
  const imageMetadata =
    images === undefined
      ? ""
      : `,"imageResources":${JSON.stringify(images.map((resource) => ({ id: resource.id, mimeType: resource.mimeType, width: resource.width, height: resource.height })))}`;
  return (
    `{"format":"inkbook","version":${version},"revision":${revision},` +
    `"page":${JSON.stringify(canonicalPage(page))}${fonts}${imageMetadata},"elements":[`
  );
}

function* canonicalMetadataFragments(
  snapshot: InkSnapshotV1,
  encoding: SnapshotMetadataEncoding = COMPACT_METADATA_ENCODING,
  normalizeBindings = true,
  sourceVersion?: number,
): Iterable<string> {
  if (normalizeBindings) {
    snapshot = bindSnapshotFontResources(snapshot);
  }
  const prefix = metadataPrefix(
    snapshot.revision,
    snapshot.page,
    snapshot,
    !normalizeBindings && textFontBindingMode(snapshot) === "legacy",
  );
  // Older image documents keep their declared reader contract during strict comparison.
  // Writers still choose the current image format through metadataPrefix above.
  yield sourceVersion === 3 || sourceVersion === 4
    ? prefix.replace(
        /^\{"format":"inkbook","version":\d+,/u,
        `{"format":"inkbook","version":${sourceVersion},`,
      )
    : prefix;
  for (let index = 0; index < snapshot.elements.length; index += 1) {
    if (index > 0) {
      yield ",";
    }
    const element = snapshot.elements[index]!;
    yield encoding === "json"
      ? JSON.stringify(canonicalElement(element))
      : serializeCanonicalElementMetadata(element);
  }
  yield "]}";
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function updateHash(hash: ChunkedSha256, input: string): void {
  hash.update(encoder.encode(input));
}

class CanonicalMetadataWriter {
  readonly #output: Uint8Array<ArrayBuffer>;
  readonly #sliceByteLimit: number;
  #offset = 0;

  public constructor(output: Uint8Array<ArrayBuffer>, sliceByteLimit: number) {
    this.#output = output;
    this.#sliceByteLimit = sliceByteLimit;
  }

  public *append(input: Uint8Array): Iterable<number> {
    for (let offset = 0; offset < input.byteLength;) {
      const end = Math.min(input.byteLength, offset + this.#sliceByteLimit);
      this.#output.set(input.subarray(offset, end), this.#offset);
      const written = end - offset;
      this.#offset += written;
      offset = end;
      yield written;
    }
  }

  public finish(): void {
    if (this.#offset !== this.#output.byteLength) {
      throw new RangeError("Metadata hash byte count is inconsistent.");
    }
  }
}

function* completeMetadataByteFragments(
  prefix: string,
  elements: Iterable<Uint8Array>,
): Iterable<Uint8Array> {
  for (let start = 0; start < prefix.length;) {
    const end = metadataSliceEnd(prefix, start, HASH_INPUT_CHARACTERS);
    yield encoder.encode(prefix.slice(start, end));
    start = end;
  }
  let first = true;
  for (const element of elements) {
    if (!first) {
      yield COMMA_BYTES;
    }
    yield element;
    first = false;
  }
  yield METADATA_SUFFIX_BYTES;
}

function* completeMetadataTextFragments(
  prefix: string,
  elements: Iterable<string>,
): Iterable<string> {
  yield prefix;
  let first = true;
  for (const element of elements) {
    if (!first) {
      yield ",";
    }
    yield element;
    first = false;
  }
  yield "]}";
}

function metadataFailure(
  code: "invalid-json" | "invalid-svg",
  message: string,
): DocumentCodecResult<never> {
  return { error: { code, message }, ok: false };
}

import { MAX_NATIVE_HASH_BYTES, hashExactUtf8Output } from "./output/chunked-output-assembler";
import { ChunkedSha256 } from "./chunked-output-sha256";

export interface DocumentHashPort {
  hash(input: string | Uint8Array): string;
}

export const SHA256_DOCUMENT_HASHER: DocumentHashPort = Object.freeze({ hash: sha256Hex });

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const hash = new ChunkedSha256();
  hash.update(bytes);
  return hash.digestHex();
}

interface MetadataSize {
  readonly metadataBytes: number;
  readonly totalInputBytes: number;
}

/** Keep the document and its decoded metadata within the existing native digest allowance. */
function allocateMetadataBytes(
  input: string,
  sizes?: MetadataSize,
): Uint8Array<ArrayBuffer> | undefined {
  return sizes !== undefined &&
    sizes.metadataBytes >= input.length &&
    sizes.metadataBytes <= sizes.totalInputBytes &&
    sizes.metadataBytes + sizes.totalInputBytes <= MAX_NATIVE_HASH_BYTES &&
    typeof crypto !== "undefined" &&
    crypto.subtle !== undefined
    ? new Uint8Array(sizes.metadataBytes)
    : undefined;
}

/** Preserve exact UTF-8 bytes and surrogate pairs across scheduler checkpoints. */
export async function sha256TextChunked(
  input: string,
  checkpoint: () => Promise<void> | undefined,
  signal?: AbortSignal,
  sizes?: MetadataSize,
): Promise<string> {
  signal?.throwIfAborted();
  const output = allocateMetadataBytes(input, sizes);
  const hash = new ChunkedSha256();
  const encoder = new TextEncoder();
  const scratch = output ?? new Uint8Array(48 * 1024);
  let bytes = 0;
  for (let offset = 0; offset < input.length;) {
    signal?.throwIfAborted();
    let end = Math.min(offset + 16 * 1024, input.length);
    const trailing = input.charCodeAt(end - 1);
    if (end < input.length && trailing >= 0xd800 && trailing <= 0xdbff) {
      end -= 1;
    }
    const { read, written } = encoder.encodeInto(
      input.slice(offset, end),
      output?.subarray(bytes) ?? scratch,
    );
    if (output === undefined) {
      hash.update(scratch.subarray(0, written));
    } else if (read !== end - offset) {
      // An inconsistent size estimate must never truncate the bytes being authenticated.
      return sha256TextChunked(input, checkpoint, signal);
    }
    bytes += written;
    offset += read;
    const pending = checkpoint();
    if (pending !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
      await pending;
    }
  }
  signal?.throwIfAborted();
  if (output === undefined) {
    return hash.digestHex();
  }
  try {
    return await hashExactUtf8Output(output.subarray(0, bytes), signal, undefined, checkpoint);
  } finally {
    signal?.throwIfAborted();
  }
}

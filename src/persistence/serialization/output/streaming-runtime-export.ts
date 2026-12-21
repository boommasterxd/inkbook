import { BackgroundFragmentCache, backgroundPathDataByteLength } from "./background";
import {
  type ChunkedOutputAssemblyOptions,
  ChunkedOutputCancelledError,
  assembleAndHashPreparedUtf8Output,
} from "./chunked-output-assembler";
import type { DocumentCodecResult, SerializedInkbookDocument } from "../types";
import { type ElementFragments, type RenderBand, elementRenderBand } from "./element-fragments";
import { EncodedByteBudget, encodedByteLength } from "./encoded-byte-budget";
import { FILE_SCHEMA_LIMITS, type InkSnapshotV1 } from "../../../domain/schema/public";
import {
  metadataPrefix as canonicalMetadataPrefix,
  canonicalMetadataSha256Async,
} from "../metadata/canonical-metadata";
import {
  documentStaticByteLength,
  documentUtf8Fragments,
  snapshotMetadataPrefix,
} from "./document-assembly";
import { MAXIMUM_TOTAL_PATH_DATA_BYTES } from "../../documents/svg-output-limits";
import { codecFailure } from "../codec-failure";
import { derivePageExtent } from "../../../domain/geometry/public";
import { serializeSvgNumber } from "../../documents/svg-number";
import { snapshotImageResources } from "./image-markup";
import { snapshotTextResources } from "./text-fonts";

interface PreparedRuntimeExport {
  readonly background: string;
  readonly bands: Readonly<Record<RenderBand, readonly Uint8Array[]>>;
  readonly metadata: readonly Uint8Array[];
  readonly lockedHeight: number;
  readonly metadataBytes: number;
  readonly metadataHash: string;
  readonly metadataPrefix: string;
  readonly totalBytes: number;
}

export type RuntimeElementFragmentResolver = (
  element: InkSnapshotV1["elements"][number],
) => ElementFragments | Promise<ElementFragments>;

export async function serializeRuntimeSnapshotToUtf8(
  snapshot: InkSnapshotV1,
  options: ChunkedOutputAssemblyOptions,
  resolveFragment: RuntimeElementFragmentResolver,
  backgroundCache = new BackgroundFragmentCache(),
): Promise<DocumentCodecResult<SerializedInkbookDocument<Uint8Array<ArrayBuffer>>>> {
  // Keep current record identities for the fragment cache while pruning font resources.
  const { fontResources: _resources, imageResources: _images, ...header } = snapshot;
  snapshot = { ...header, ...snapshotTextResources(snapshot), ...snapshotImageResources(snapshot) };
  const prepared = await prepareRuntimeExport(snapshot, options, resolveFragment, backgroundCache);
  if (!prepared.ok) {
    return prepared;
  }
  const { value } = prepared;
  const assembled = await assembleAndHashPreparedUtf8Output(
    runtimeDocumentFragments(snapshot, value),
    value.totalBytes,
    { ...options, maximumBytes: FILE_SCHEMA_LIMITS.totalInputBytes },
  );
  return {
    ok: true,
    value: {
      hash: assembled.hash,
      lockedHeight: value.lockedHeight,
      metadataBytes: value.metadataBytes,
      snapshot,
      snapshotHash: value.metadataHash,
      svg: assembled.output,
      totalBytes: assembled.totalBytes,
    },
  };
}

async function prepareRuntimeExport(
  snapshot: InkSnapshotV1,
  options: ChunkedOutputAssemblyOptions,
  resolveFragment: RuntimeElementFragmentResolver,
  backgroundCache: BackgroundFragmentCache,
): Promise<DocumentCodecResult<PreparedRuntimeExport>> {
  const metadataPrefix = snapshotMetadataPrefix(snapshot.revision, snapshot.page, snapshot);
  const canonicalPrefix = canonicalMetadataPrefix(snapshot.revision, snapshot.page, snapshot);
  const metadataPrefixBytes = encodedByteLength(metadataPrefix);
  let canonicalMetadataBytes = encodedByteLength(canonicalPrefix) + 2;
  const metadataBudget = new EncodedByteBudget(
    FILE_SCHEMA_LIMITS.metadataBytes,
    metadataPrefixBytes,
  );
  const outputBudget = new EncodedByteBudget(
    FILE_SCHEMA_LIMITS.totalInputBytes,
    metadataPrefixBytes,
  );
  let maximumBottom: number | null = null;
  // Collect references while charging each validated fragment. The byte buffers stay shared.
  const bands: Record<RenderBand, Uint8Array[]> = { image: [], highlight: [], content: [] };
  const metadata: Uint8Array[] = [];
  const canonical: Uint8Array[] = [];
  const pathDataBudget = new EncodedByteBudget(MAXIMUM_TOTAL_PATH_DATA_BYTES);
  for (let index = 0; index < snapshot.elements.length; index += 1) {
    options.signal?.throwIfAborted();
    const element = snapshot.elements[index]!;
    const resolved = resolveFragment(element);
    // oxlint-disable-next-line no-await-in-loop -- Charge each resolved fragment to the remaining budget before resolving the next.
    const fragment = resolved instanceof Promise ? await resolved : resolved;
    bands[elementRenderBand(fragment.element)].push(fragment.svgUtf8);
    metadata.push(fragment.metadataUtf8);
    canonical.push(fragment.canonicalMetadataUtf8);
    const separatorBytes = index === 0 ? 0 : 1;
    canonicalMetadataBytes += fragment.canonicalMetadataBytes + separatorBytes;
    if (
      !metadataBudget.tryReserve(fragment.metadataBytes + separatorBytes) ||
      !outputBudget.tryReserve(fragment.bytes + separatorBytes) ||
      !pathDataBudget.tryReserve(fragment.pathDataBytes)
    ) {
      return limitFailure();
    }
    maximumBottom = Math.max(maximumBottom ?? 0, fragment.bottom);
    const pending = options.checkpoint?.();
    if (pending !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
      await pending;
    }
  }
  if (!metadataBudget.tryReserve(2)) {
    return limitFailure();
  }
  const extent = derivePageExtent(snapshot.page, maximumBottom);
  const lockedHeight = Number(serializeSvgNumber(extent.lockedHeight));
  if (
    !pathDataBudget.tryReserve(backgroundPathDataByteLength(snapshot.page.background, lockedHeight))
  ) {
    return limitFailure();
  }
  const background = backgroundCache.resolve(
    snapshot.page,
    lockedHeight,
    FILE_SCHEMA_LIMITS.totalInputBytes,
  );
  if (background === null) {
    return limitFailure();
  }
  const metadataHash = await canonicalMetadataSha256Async(
    canonicalPrefix,
    canonical,
    canonicalMetadataBytes,
    options,
  );
  const remainingStaticBytes =
    documentStaticByteLength(
      snapshot.revision,
      lockedHeight,
      metadataPrefix,
      background,
      snapshot,
    ) - metadataPrefixBytes;
  if (!outputBudget.tryReserve(remainingStaticBytes)) {
    return limitFailure();
  }
  return {
    ok: true,
    value: {
      background,
      bands,
      metadata,
      lockedHeight,
      metadataBytes: metadataBudget.usedBytes,
      metadataHash,
      metadataPrefix,
      totalBytes: outputBudget.usedBytes,
    },
  };
}

function runtimeDocumentFragments(
  snapshot: InkSnapshotV1,
  prepared: PreparedRuntimeExport,
): Iterable<Uint8Array> {
  return documentUtf8Fragments(
    snapshot.revision,
    prepared.lockedHeight,
    prepared.metadataPrefix,
    prepared.metadataHash,
    {
      snapshot,
      ...prepared.bands,
      metadata: prepared.metadata,
    },
    prepared.background,
  );
}

function limitFailure(): DocumentCodecResult<never> {
  return codecFailure("static-output-limit-exceeded", "Generated document exceeds file limits.");
}

export async function decodeRuntimeOutput(
  serialize: () => Promise<DocumentCodecResult<SerializedInkbookDocument<Uint8Array<ArrayBuffer>>>>,
  signal?: AbortSignal,
): Promise<DocumentCodecResult<SerializedInkbookDocument>> {
  try {
    const serialized = await serialize();
    if (!serialized.ok) {
      return serialized;
    }
    return {
      ok: true,
      value: { ...serialized.value, svg: new TextDecoder().decode(serialized.value.svg) },
    };
  } catch (error) {
    if (signal?.aborted) {
      throw new ChunkedOutputCancelledError();
    }
    throw error;
  }
}

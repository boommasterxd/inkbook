import type { DocumentRuntimeRequest, RuntimeSliceContext } from "../types";
import {
  type ExportGeometryWireRequest,
  decodeExportGeometryRequest,
} from "./export-geometry-wire";
import type {
  InkElementV1,
  InkSnapshotV1,
  StrokeSamplesV1,
} from "../../../../domain/schema/public";
import { type PackedElements, unpackElementsSteps } from "./element-wire-codec";
import {
  type PackedModelSyncElements,
  expandModelSyncPointArenaSteps,
} from "./model-sync-point-arena";
import { type UnlockWireRequest, decodeUnlockRequest } from "./unlock-request-wire";
import type { ModelSyncWireRequest } from "./model-sync-wire";
import { assertImportInkRequest } from "./ink-import-wire";
import { assertScenePathRequest } from "../model/scene-path-limits";
import { consumeSerializationSteps } from "../../../serialization/output/serialization-model-preparation";
import { documentElementWireLimitSteps } from "./packed-element-wire-limits";
import { isRuntimeWireRequestType } from "./wire-message-types";

export interface FullExportWireRequest extends Omit<
  Extract<DocumentRuntimeRequest, { type: "export-full" }>,
  "snapshot" | "type"
> {
  readonly snapshot: Omit<InkSnapshotV1, "elements"> & { readonly elements: PackedElements };
  readonly type: "export-full-wire";
}

export interface IncrementalExportWireRequest extends Omit<
  Extract<DocumentRuntimeRequest, { type: "export-incremental" }>,
  "changedElements" | "type"
> {
  readonly changedElements?: PackedElements;
  readonly type: "export-incremental-wire";
}

export type DocumentRuntimeWireRequest =
  | Exclude<
      DocumentRuntimeRequest,
      {
        type:
          | "export-full"
          | "export-incremental"
          | "model-sync-full"
          | "model-sync-incremental"
          | "prepare-export-geometry"
          | "unlock";
      }
    >
  | FullExportWireRequest
  | ExportGeometryWireRequest
  | IncrementalExportWireRequest
  | ModelSyncWireRequest
  | UnlockWireRequest;

export function decodeRuntimeRequestChunked(
  request: unknown,
  context: RuntimeSliceContext,
  resolvePoints?: (id: string, retired?: boolean) => StrokeSamplesV1,
): Promise<DocumentRuntimeRequest> {
  return consumeSerializationSteps(decodeRuntimeRequestSteps(request, resolvePoints), context);
}

function* decodeRuntimeRequestSteps(
  request: unknown,
  resolvePoints?: (id: string, retired?: boolean) => StrokeSamplesV1,
): Generator<void, DocumentRuntimeRequest> {
  if (!isDocumentRuntimeWireRequest(request)) {
    throw new TypeError("Worker request does not match the runtime wire protocol.");
  }
  if (request.type === "unlock") {
    return decodeUnlockRequest(request);
  }
  if (request.type === "prepare-export-geometry") {
    return decodeExportGeometryRequest(request);
  }
  if (request.type === "import-ink") {
    assertImportInkRequest(request);
  }
  if (request.type === "prepare-scene-paths") {
    assertScenePathRequest(request);
    if (!Number.isSafeInteger(request.basisRevision) || request.basisRevision < 0) {
      throw new TypeError("Invalid scene preparation revision.");
    }
  }
  if (request.type === "export-full-wire") {
    return {
      ...request,
      snapshot: yield* decodeFullSnapshot(request.snapshot, decodePackedElements),
      type: "export-full",
    };
  }
  if (request.type === "model-sync-full-wire") {
    return {
      ...request,
      snapshot: yield* decodeFullSnapshot(request.snapshot, decodeModelSyncElements),
      type: "model-sync-full",
    };
  }
  if (request.type === "export-incremental-wire") {
    const { changedElements, ...identity } = request;
    return {
      ...identity,
      ...(changedElements === undefined
        ? {}
        : { changedElements: yield* decodePackedElements(changedElements, resolvePoints) }),
      type: "export-incremental",
    };
  }
  if (request.type === "model-sync-incremental-wire") {
    const { changedElements, ...identity } = request;
    return {
      ...identity,
      ...(changedElements === undefined
        ? {}
        : { changedElements: yield* decodeModelSyncElements(changedElements, resolvePoints) }),
      type: "model-sync-incremental",
    };
  }
  return request;
}

function* decodeFullSnapshot<T>(
  snapshot: Omit<InkSnapshotV1, "elements"> & { readonly elements: T },
  decode: (elements: T) => Generator<void, InkElementV1[]>,
): Generator<void, InkSnapshotV1> {
  const header = {
    ...snapshot,
    page: { ...snapshot.page, background: { ...snapshot.page.background } },
  };
  return { ...header, elements: yield* decode(header.elements) };
}

function* decodePackedElements(
  packed: PackedElements,
  resolvePoints?: (id: string, retired?: boolean) => StrokeSamplesV1,
): Generator<void, InkElementV1[]> {
  yield* documentElementWireLimitSteps(packed);
  return yield* unpackElementsSteps(packed, resolvePoints);
}

function* decodeModelSyncElements(
  elements: PackedModelSyncElements,
  resolvePoints?: (id: string, retired?: boolean) => StrokeSamplesV1,
): Generator<void, InkElementV1[]> {
  const packed = yield* expandModelSyncPointArenaSteps(elements);
  return yield* decodePackedElements(packed, resolvePoints);
}

/** Only identities and job-class fields are needed before bounded runtime admission. */
export function runtimeRequestAdmissionHeader(
  request: DocumentRuntimeWireRequest,
): DocumentRuntimeRequest {
  if (request.type === "export-full-wire") {
    return {
      ...request,
      snapshot: { ...request.snapshot, elements: [] },
      type: "export-full",
    };
  }
  if (request.type === "model-sync-full-wire") {
    return {
      ...request,
      snapshot: { ...request.snapshot, elements: [] },
      type: "model-sync-full",
    };
  }
  if (request.type === "export-incremental-wire") {
    return {
      ...request,
      changedElements: [],
      type: "export-incremental",
    };
  }
  if (request.type === "model-sync-incremental-wire") {
    return {
      ...request,
      changedElements: [],
      type: "model-sync-incremental",
    };
  }
  if (request.type === "unlock") {
    return { identity: request.identity, input: "", type: "unlock" };
  }
  if (request.type === "prepare-export-geometry") {
    return { identity: request.identity, input: "", type: "prepare-export-geometry" };
  }
  return request;
}

export function isDocumentRuntimeWireRequest(value: unknown): value is DocumentRuntimeWireRequest {
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    typeof value.type !== "string"
  ) {
    return false;
  }
  return isRuntimeWireRequestType(value.type);
}

import {
  type DocumentIntegrityManifest,
  prepareDocumentIntegrityManifest,
  sameDocumentIntegrityManifest,
} from "../../serialization/public";
import type { InkElementV1, InkSnapshotV1 } from "../../../domain/schema/public";
import type { AutosaveCoordinatorOptions } from "./types";
import { CanonicalMetadataCache } from "../../serialization/metadata/canonical-metadata-cache";
import type { ExportSuccess } from "../../worker/protocol";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { adoptOwnedSvgOutput } from "../../scheduling/owned-svg-output";
import { createMainThreadCheckpoint } from "../../scheduling/main-thread-checkpoint";
import { matchesCanonicalImageOutput } from "../../serialization/output/font-output-binding";
import { snapshotImageResources } from "../../serialization/output/image-markup";

import { snapshotTextResources } from "../../serialization/output/text-fonts";

export type ExportIntegrityDecision = "cancelled" | "fail" | "match" | "retry-full";

export class AutosaveExportIntegrity {
  #retryUsed = false;
  readonly #metadata: CanonicalMetadataCache;

  public clear(): void {
    this.#metadata.clear();
  }

  public constructor(
    readonly waitForBackground?: () => Promise<void> | undefined,
    ownsElement?: (element: InkElementV1) => boolean,
    readonly workScheduler?: WorkScheduler,
  ) {
    this.#metadata = new CanonicalMetadataCache(ownsElement);
  }

  public async verify(
    snapshot: () => InkSnapshotV1,
    workerManifest: DocumentIntegrityManifest,
    signal?: AbortSignal,
    isCurrent: () => boolean = () => true,
    output?: string | Uint8Array,
  ): Promise<ExportIntegrityDecision> {
    let matches = false;
    try {
      const checkpoint = createMainThreadCheckpoint(this.workScheduler, this.waitForBackground);
      const ready = checkpoint();
      if (ready !== undefined) {
        await ready;
      }
      if (signal?.aborted || !isCurrent()) {
        return "cancelled";
      }
      const value = snapshot();
      const assertCurrent = (): void => {
        if (signal?.aborted || !isCurrent()) {
          throw new Error("Obsolete export integrity check.");
        }
      };
      const currentCheckpoint = (): Promise<void> | undefined => {
        assertCurrent();
        const pending = checkpoint();
        if (pending !== undefined) {
          return pending.then(assertCurrent);
        }
        assertCurrent();
        return undefined;
      };
      const digest = await this.#metadata.digest(value, currentCheckpoint, signal);
      const resumable = currentCheckpoint();
      if (resumable !== undefined) {
        await resumable;
      }
      const manifest = await prepareDocumentIntegrityManifest(value, digest, currentCheckpoint);
      if (sameDocumentIntegrityManifest(workerManifest, manifest)) {
        const pending = currentCheckpoint();
        if (pending !== undefined) {
          await pending;
        }
        matches = await matchesCanonicalImageOutput(
          output,
          snapshotTextResources(value).fontResources ?? [],
          snapshotImageResources(value, true).imageResources ?? [],
          currentCheckpoint,
        );
      }
    } catch {
      // An invalid authoritative snapshot is an integrity failure, never a writable state.
    }
    if (signal?.aborted || !isCurrent()) {
      return "cancelled";
    }
    if (matches) {
      this.#retryUsed = false;
      return "match";
    }
    if (this.#retryUsed) {
      return "fail";
    }
    this.#retryUsed = true;
    return "retry-full";
  }

  public verifyExport(
    result: ExportSuccess,
    document: AutosaveCoordinatorOptions["documentSource"],
    isCurrent: () => boolean,
  ): Promise<ExportIntegrityDecision> {
    return this.verify(
      () => document.integritySnapshot?.() ?? document.snapshot(),
      result.integrityManifest,
      undefined,
      isCurrent,
      result.output,
    );
  }
}

export async function inspectIntegrityBoundExport(
  result: ExportSuccess,
  waitForBackground?: () => Promise<void> | undefined,
  workScheduler?: WorkScheduler,
) {
  const trusted = await adoptOwnedSvgOutput(result.output, result.outputHash, {
    ...(waitForBackground ? { waitForBackground } : {}),
    ...(workScheduler ? { workScheduler } : {}),
  });
  if (trusted.revision !== result.modelRevision) {
    throw new TypeError("Export revision mismatch.");
  }
  if (trusted.snapshotHash !== result.integrityManifest.contentDigest) {
    throw new TypeError("Export snapshot digest mismatch.");
  }
  return {
    ...trusted,
    ...(result.totalBytes === undefined ? {} : { totalBytes: result.totalBytes }),
  };
}

export function createAutosaveExportIntegrity(
  options: AutosaveCoordinatorOptions,
): AutosaveExportIntegrity {
  return new AutosaveExportIntegrity(
    options.waitForBackground,
    options.documentSource.ownsIntegrityElement,
    options.workScheduler,
  );
}

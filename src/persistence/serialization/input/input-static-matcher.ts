import { inputFailure, staticInputFailure } from "./chunked-input-utils";
import type { ChunkedInputCheckpoint } from "./chunked-input-types";
import type { DocumentCodecResult } from "../types";
import { FILE_SCHEMA_LIMITS } from "../../../domain/schema/public";
import type { InkSnapshotV1 } from "../../../domain/schema/public";
import type { MigratedSnapshot } from "../metadata/document-migration";
import type { SafeStaticProof } from "./safe-static-proof";
import type { SafeSvgPrelude } from "../../documents/safe-svg-validator";
import { StreamingSafeStaticValidator } from "./streaming-safe-static";
import { StreamingStaticIntegrityMatcher } from "./streaming-static-integrity";
import { backgroundFitsStaticLimit } from "../output/background";
import { isCanonicalLockedHeight } from "../output/locked-height";
import { prepareValidatedTextFontBindings } from "./validated-text-font-bindings";

export type InputStaticMatcher = StreamingSafeStaticValidator | StreamingStaticIntegrityMatcher;

/** Select the static check only after envelope identity and metadata binding have succeeded. */
export function createInputStaticMatcher(options: {
  readonly checkpoint: () => Promise<void> | undefined;
  readonly prelude: SafeSvgPrelude;
  readonly proof: SafeStaticProof | undefined;
  readonly snapshot: InkSnapshotV1;
  readonly validation: "canonical" | "safe";
}): InputStaticMatcher | null {
  if (options.proof !== undefined) {
    return null;
  }
  const { prelude } = options;
  return options.validation === "safe"
    ? new StreamingSafeStaticValidator(
        options.checkpoint,
        prelude.version,
        prelude.imageResources ?? [],
      )
    : new StreamingStaticIntegrityMatcher(options.snapshot, prelude.lockedHeight);
}

export function finishInputStaticMatcher(
  matcher: InputStaticMatcher | null,
  proof: SafeStaticProof | undefined,
): DocumentCodecResult<undefined> {
  if (proof !== undefined) {
    return { ok: true, value: undefined };
  }
  if (matcher === null || !matcher.finish()) {
    return inputFailure("invalid-svg", "Document does not satisfy the safe SVG envelope.");
  }
  return { ok: true, value: undefined };
}

/** Validate root identity and presentation limits before starting static matching. */
export async function prepareInputStaticModel(
  migrated: MigratedSnapshot,
  prelude: SafeSvgPrelude,
  checkpoint: ChunkedInputCheckpoint,
): ReturnType<typeof prepareValidatedTextFontBindings> {
  if (migrated.sourceVersion !== prelude.version) {
    return inputFailure("migration-failed", "Root and snapshot source versions do not match.");
  }
  const { snapshot } = migrated;
  const bound = await prepareValidatedTextFontBindings(snapshot, prelude, checkpoint);
  if (!bound.ok) {
    return bound;
  }
  if (snapshot.revision !== prelude.revision) {
    return inputFailure("revision-mismatch", "Root and snapshot revisions do not match.");
  }
  const { maximumBottom } = migrated.derivations;
  if (!isCanonicalLockedHeight(snapshot.page, maximumBottom, prelude.lockedHeight)) {
    return inputFailure(
      "locked-height-mismatch",
      "The SVG viewBox height is not the derived locked height.",
    );
  }
  if (
    !backgroundFitsStaticLimit(
      snapshot.page.background,
      prelude.lockedHeight,
      FILE_SCHEMA_LIMITS.totalInputBytes,
    )
  ) {
    return inputFailure(
      "static-path-mismatch",
      "Static SVG background exceeds the canonical limit.",
    );
  }
  return bound;
}

export async function consumeStaticRemainder(
  input: string,
  initialOffset: number,
  stepCharacters: number,
  port: {
    readonly checkpoint: ChunkedInputCheckpoint;
    failure(): InputStaticMatcher["failure"] | undefined;
    write(chunk: string): Promise<boolean>;
  },
): Promise<DocumentCodecResult<undefined>> {
  let offset = initialOffset;
  while (offset < input.length) {
    const end = Math.min(offset + stepCharacters, input.length);
    // oxlint-disable-next-line no-await-in-loop -- Feed the stateful parser in source order.
    if (!(await port.write(input.slice(offset, end)))) {
      return staticInputFailure(port.failure());
    }
    offset = end;
    if (offset < input.length) {
      const pending = port.checkpoint();
      if (pending !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        await pending;
      }
    }
  }
  return { ok: true, value: undefined };
}

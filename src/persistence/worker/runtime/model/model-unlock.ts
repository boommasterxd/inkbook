import type {
  InkSnapshotV1,
  SnapshotValidationDerivations,
  StrokeSamplesV1,
} from "../../../../domain/schema/public";
import { type RuntimeInkSnapshot, type RuntimeStrokeSamples, copyParsed } from "./runtime-elements";
import type { CommitRuntimeReset } from "../../../serialization/output/incremental-document-serializer-types";
import type { IncrementalDocumentSerializer } from "../../../serialization/public";
import { RuntimeModelError } from "./runtime-model-error";
import type { RuntimeSliceContext } from "../types";
import type { SafeStaticProof } from "../../../serialization/input/safe-static-proof";
import type { StrokeSampleEncodingCache } from "../../../serialization/metadata/stroke-sample-encoding-cache";
import type { ValidatedSnapshotConsumer } from "../../../serialization/metadata/validated-snapshot-adoption";
import { parseRuntimeInput } from "./parse-runtime-input";
import { prepareDuringUnlock } from "../unlock-preparation";

interface UnlockOwner {
  readonly serializer: IncrementalDocumentSerializer;
  readonly pointCopies: WeakMap<StrokeSamplesV1, RuntimeStrokeSamples>;
  readonly ownsTransferredSamples: boolean;
  readonly confirm: () => void;
}

interface StagedUnlock {
  snapshot?: RuntimeInkSnapshot;
  encodings?: StrokeSampleEncodingCache;
  commit?: CommitRuntimeReset;
}

/** The parser owns final validation. No staged state is published during batch delivery. */
export async function unlockRuntimeModel(
  input: string | Uint8Array,
  owner: UnlockOwner,
  context?: RuntimeSliceContext,
  send?: ValidatedSnapshotConsumer,
  safeStaticProof?: SafeStaticProof,
) {
  const staged: StagedUnlock = {};
  const parsed = await parseRuntimeInput(
    input,
    context,
    async (validated, derivations, signal) => {
      const local = context === undefined ? undefined : { ...context, signal };
      const snapshot = await copyParsed(validated, derivations, owner.pointCopies, local);
      signal.throwIfAborted();
      staged.snapshot = snapshot;
      if (local && owner.ownsTransferredSamples && send) {
        staged.commit = await prepareDuringUnlock(
          signal,
          (shared) => send(snapshot, derivations, shared),
          (shared) => stageReset(owner, snapshot, derivations, { ...local, signal: shared }),
        );
      } else {
        await send?.(snapshot, derivations, signal);
      }
    },
    owner.ownsTransferredSamples ? "worker-safe" : "safe",
    context === undefined
      ? owner.serializer.sampleEncodingCache
      : (encodings) => {
          staged.encodings = encodings;
        },
    safeStaticProof,
  );
  if (!parsed.ok) {
    throw new RuntimeModelError(parsed.error.code, false);
  }
  context?.signal.throwIfAborted();
  if (!staged.snapshot) {
    throw new RuntimeModelError("snapshot-invalid", false);
  }
  const { derivations, hash, lockedHeight, requiresCanonicalRewrite, sourceVersion } = parsed.value;
  const snapshot = await adoptUnlock(
    owner,
    { ...staged, snapshot: staged.snapshot },
    derivations,
    context,
  );
  return { lockedHeight, outputHash: hash, requiresCanonicalRewrite, snapshot, sourceVersion };
}

async function stageReset(
  owner: UnlockOwner,
  snapshot: InkSnapshotV1,
  derivations: SnapshotValidationDerivations,
  context: RuntimeSliceContext,
): Promise<CommitRuntimeReset> {
  const reset = await owner.serializer.stageRuntimeReset(snapshot, context, true, {
    adopt: owner.confirm,
    derivations,
  });
  if (!reset.ok) {
    throw new RuntimeModelError(reset.error.code, false);
  }
  return reset.value;
}

async function adoptUnlock(
  owner: UnlockOwner,
  staged: StagedUnlock & { snapshot: InkSnapshotV1 },
  derivations: SnapshotValidationDerivations,
  context: RuntimeSliceContext | undefined,
): Promise<InkSnapshotV1> {
  const { serializer } = owner;
  const commit =
    context && (staged.commit ?? (await stageReset(owner, staged.snapshot, derivations, context)));
  const result =
    context && commit
      ? await commit(context, staged.encodings)
      : serializer.resetValidatedRuntime(staged.snapshot, derivations, true);
  if (!result.ok) {
    throw new RuntimeModelError(result.error.code, false);
  }
  const canonical = context === undefined ? serializer.currentSnapshot() : result.value;
  if (!canonical) {
    throw new RuntimeModelError("snapshot-invalid", false);
  }
  if (context === undefined) {
    owner.confirm();
  }
  return canonical;
}

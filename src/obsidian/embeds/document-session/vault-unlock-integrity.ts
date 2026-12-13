import type { ElementStore, StoreSliceScheduler } from "../../../domain/store/public";
import type { InkSnapshotV1, TextElementV2 } from "../../../domain/schema/public";
import { RENDER_BANDS, renderBandOf } from "../../../domain/commands/render-bands";

export interface VaultTextUnlockCandidate {
  readonly element: TextElementV2;
  readonly index: number;
}

/** Prove bounded batch adoption without serializing trusted worker elements again. */
export async function verifyVaultUnlockIntegrity(options: {
  readonly snapshot: InkSnapshotV1;
  readonly store: ElementStore;
  readonly scheduler: StoreSliceScheduler;
  readonly textCandidates?: VaultTextUnlockCandidate[];
}): Promise<void> {
  const { snapshot, store, scheduler } = options;
  const checkpoint = async (): Promise<void> => {
    if (scheduler.isCancelled?.()) {
      throw new Error("Unlock integrity verification cancelled.");
    }
    await scheduler.yieldControl();
    if (scheduler.isCancelled?.()) {
      throw new Error("Unlock integrity verification cancelled.");
    }
  };
  if (store.size !== snapshot.elements.length) {
    throw divergence();
  }
  const ranks = { image: 0, content: 0, highlight: 0 };
  let previousBand = -1;
  for (let index = 0; index < snapshot.elements.length; index += 1) {
    if (scheduler.isCancelled?.()) {
      throw new Error("Unlock integrity verification cancelled.");
    }
    const element = snapshot.elements[index]!;
    const band = renderBandOf(element);
    const rank = store.getRank(element.id);
    if (
      store.get(element.id)?.element !== element ||
      rank?.band !== band ||
      rank.rank !== ranks[band] ||
      RENDER_BANDS.indexOf(band) < previousBand
    ) {
      throw divergence();
    }
    previousBand = RENDER_BANDS.indexOf(band);
    ranks[band] += 1;
    if (element.kind === "text") {
      options.textCandidates?.push({ element, index });
    }
    if (scheduler.shouldYield()) {
      // oxlint-disable-next-line no-await-in-loop -- Resume this work slice only after scheduler admission.
      await checkpoint();
    }
  }
  if (scheduler.isCancelled?.()) {
    throw new Error("Unlock integrity verification cancelled.");
  }
}

function divergence(): Error {
  return new Error("The unlock snapshot, batches, and finalized store diverged.");
}

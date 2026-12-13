import type {
  AppliedElementMutation,
  AppliedRemovalResult,
  ElementMutation,
  ElementMutationCommitResult,
  ElementRank,
  PreparedElementMutation,
  PreparedElementMutationResult,
  StoreDelta,
  StoreSliceScheduler,
} from "../types";
import type { ElementMutationPlan, MutationSource } from "./element-mutation-types";
import { type HistoryBandState, HistoryBandStates } from "./history-band-state";
import {
  type OwnedMutationHistory,
  type OwnedMutationReplay,
  STABLE_RELATIVE_ORDER,
  captureOwnedMutationHistory,
} from "./owned-mutation-history";
import { assertElementUnlocked, protectElementDelta } from "../records/element-lock";
import type { ArrangeAction } from "../../commands/arrange";
import type { InkElementV1 } from "../../schema/public";
import type { MutationOrder } from "./mutation-order";
import { MutationPreparationScheduler } from "./mutation-preparation-scheduler";
import { createPreparedElementMutation } from "../types";
import { createRemovalTransition } from "./removal-transition";
import { isRetainedMutationDirection } from "./mutation-history";
import { ownedHistoryReplaySteps } from "./owned-history-replay";
import { planElementMutation } from "./element-mutation";
import { prepareAppendMutation } from "./append-mutation";
import { prepareArrangementMutation } from "./arrangement-mutation";
import { prepareRemovalMutation } from "./removal-mutation";

interface VersionedMutationSource extends MutationSource {
  readonly mutationVersion: number;
  readonly ranks: ReadonlyMap<string, ElementRank>;
}

export class PreparedElementMutations {
  readonly #adopt: (
    plan: ElementMutationPlan,
    beforeNotify?: () => void,
  ) => ElementMutationCommitResult;
  readonly #prepared = new WeakMap<
    PreparedElementMutation,
    { readonly mutationVersion: number; readonly plan: ElementMutationPlan }
  >();
  readonly #readVersion: () => number;
  readonly #readSource: () => VersionedMutationSource;
  readonly #trustedRemovalVersions = new WeakMap<ElementMutation, number>();
  readonly #ownedHistory = new WeakMap<AppliedElementMutation, OwnedMutationHistory>();
  readonly #bandStates = new HistoryBandStates();
  readonly #retainedReplays = new WeakSet<ElementMutationPlan>();
  readonly #trustedOrders = new WeakMap<
    ElementMutation,
    {
      readonly mutationVersion: number;
      readonly order: MutationOrder;
    }
  >();

  public constructor(
    readSource: () => VersionedMutationSource,
    readVersion: () => number,
    adopt: (plan: ElementMutationPlan, beforeNotify?: () => void) => ElementMutationCommitResult,
  ) {
    this.#readSource = readSource;
    this.#readVersion = readVersion;
    this.#adopt = adopt;
  }

  public async createRemovalMutationTimeSliced(
    ids: ReadonlySet<string> | readonly string[],
    scheduler: StoreSliceScheduler,
  ): Promise<ElementMutation | "cancelled" | null> {
    const source = this.#readSource();
    const prepared = await prepareRemovalMutation(ids, source, {
      isCancelled: () =>
        source.mutationVersion !== this.#readVersion() || (scheduler.isCancelled?.() ?? false),
      shouldYield: scheduler.shouldYield,
      yieldControl: scheduler.yieldControl,
    });
    if (source.mutationVersion !== this.#readVersion() || scheduler.isCancelled?.()) {
      return "cancelled";
    }
    if (prepared === null || prepared === "cancelled") {
      return prepared;
    }
    this.#trustedRemovalVersions.set(prepared.mutation, source.mutationVersion);
    this.#trustedOrders.set(prepared.mutation, {
      mutationVersion: source.mutationVersion,
      order: prepared.order,
    });
    return prepared.mutation;
  }

  public prepare(
    mutation: ElementMutation,
    scheduler: StoreSliceScheduler,
    replay?: AppliedElementMutation,
  ): Promise<PreparedElementMutationResult> {
    if (isRetainedMutationDirection(mutation)) {
      throw new RangeError("Opaque history directions require prepareHistoryReplay.");
    }
    return this.#prepare(mutation, scheduler, replay);
  }

  /** Retain canonical records without exposing duplicate mutable sample payloads. */
  public async prepareElementRemoval(
    ids: ReadonlySet<string> | readonly string[],
    scheduler: StoreSliceScheduler,
  ): Promise<PreparedElementMutationResult> {
    const version = this.#readVersion();
    const mutation = await this.createRemovalMutationTimeSliced(ids, scheduler);
    if (mutation === "cancelled" || version !== this.#readVersion() || scheduler.isCancelled?.()) {
      return { status: "cancelled", token: null };
    }
    if (mutation === null) {
      return { status: "noop", token: null };
    }
    return this.#prepare(mutation, scheduler, undefined, false, true);
  }

  public async prepareArrangement(
    action: ArrangeAction,
    selection: ReadonlySet<string>,
    scheduler: StoreSliceScheduler,
  ): Promise<PreparedElementMutationResult> {
    const source = this.#readSource();
    if (scheduler.protectLocked === true) {
      const work = new MutationPreparationScheduler(scheduler);
      for (const id of selection) {
        // oxlint-disable-next-line no-await-in-loop -- Admit each selected ID before checking whether its record is locked.
        if (!(work.checkpoint() || (await work.resume()))) {
          return { status: "cancelled", token: null };
        }
        const element = source.records.get(id)?.element;
        if (element !== undefined) {
          assertElementUnlocked(element);
        }
      }
    }
    const prepared = await prepareArrangementMutation(
      { bands: source.bands, ranks: source.ranks },
      action,
      selection,
      {
        ...scheduler,
        isCancelled: () =>
          source.mutationVersion !== this.#readVersion() || (scheduler.isCancelled?.() ?? false),
      },
    );
    return this.#prepareTrustedOrder(prepared, source.mutationVersion, scheduler);
  }

  public async prepareAppend(
    elements: readonly InkElementV1[],
    scheduler: StoreSliceScheduler,
  ): Promise<PreparedElementMutationResult> {
    const source = this.#readSource();
    const prepared = await prepareAppendMutation(source, elements, {
      ...scheduler,
      isCancelled: () =>
        source.mutationVersion !== this.#readVersion() || (scheduler.isCancelled?.() ?? false),
    });
    return this.#prepareTrustedOrder(prepared, source.mutationVersion, scheduler);
  }

  #prepareTrustedOrder(
    prepared:
      { readonly mutation: ElementMutation; readonly order: MutationOrder } | "cancelled" | null,
    mutationVersion: number,
    scheduler: StoreSliceScheduler,
  ): Promise<PreparedElementMutationResult> {
    if (
      prepared === "cancelled" ||
      mutationVersion !== this.#readVersion() ||
      scheduler.isCancelled?.()
    ) {
      return Promise.resolve({ status: "cancelled", token: null });
    }
    if (prepared === null) {
      return Promise.resolve({ status: "noop", token: null });
    }
    this.#trustedOrders.set(prepared.mutation, {
      mutationVersion,
      order: prepared.order,
    });
    return this.#prepare(prepared.mutation, scheduler);
  }

  /** Only transitions retained by this store can select private canonical replay values. */
  public prepareHistoryReplay(
    mutation: ElementMutation,
    scheduler: StoreSliceScheduler,
    replay: AppliedElementMutation,
  ): Promise<PreparedElementMutationResult> {
    return this.#prepare(mutation, scheduler, replay, true);
  }

  async #prepare(
    mutation: ElementMutation,
    scheduler: StoreSliceScheduler,
    replay?: AppliedElementMutation,
    retained = false,
    retainedOnly = false,
  ): Promise<PreparedElementMutationResult> {
    const source = this.#readSource();
    const work = {
      isCancelled: () =>
        source.mutationVersion !== this.#readVersion() || (scheduler.isCancelled?.() ?? false),
      shouldYield: scheduler.shouldYield,
      yieldControl: scheduler.yieldControl,
    };
    let proof = this.#replayProof(mutation, replay);
    if (retained) {
      if (proof === undefined || replay === undefined) {
        throw new RangeError("History transition is not retained by this store.");
      }
      const pendingMutation = new MutationPreparationScheduler(work).run(
        ownedHistoryReplaySteps(mutation, replay, proof.history, source.records),
      );
      const retainedMutation =
        pendingMutation instanceof Promise ? await pendingMutation : pendingMutation;
      if (retainedMutation === "cancelled") {
        return { status: "cancelled", token: null };
      }
      proof = { ...proof, retainedMutation };
    }
    let plan: ElementMutationPlan | "cancelled" | null;
    try {
      plan = await planElementMutation(source, mutation, work, replay, {
        retainedOnly,
        trustedRemoval:
          replay === undefined &&
          this.#trustedRemovalVersions.get(mutation) === source.mutationVersion,
        ...(proof === undefined ? {} : { ownedReplay: proof }),
        ...(this.#trustedOrders.get(mutation)?.mutationVersion === source.mutationVersion
          ? { trustedOrder: this.#trustedOrders.get(mutation)!.order }
          : {}),
      });
    } finally {
      // Removal's public direction can live in history. Only prepared tokens own
      // the staged mutable band and rank arrays after this handoff.
      this.#trustedOrders.delete(mutation);
    }
    if (
      plan === "cancelled" ||
      source.mutationVersion !== this.#readVersion() ||
      scheduler.isCancelled?.()
    ) {
      return { status: "cancelled", token: null };
    }
    if (plan === null) {
      return { status: "noop", token: null };
    }
    if (
      !(await protectElementDelta(
        plan.delta,
        { ...scheduler, isCancelled: work.isCancelled },
        replay !== undefined,
      ))
    ) {
      return { status: "cancelled", token: null };
    }
    if (retained) {
      this.#retainedReplays.add(plan);
    }
    const token = createPreparedElementMutation();
    this.#prepared.set(token, { mutationVersion: source.mutationVersion, plan });
    return { status: "prepared", token };
  }

  public commit(
    token: PreparedElementMutation,
    beforeNotify?: () => void,
  ): ElementMutationCommitResult {
    const prepared = this.#prepared.get(token);
    this.#prepared.delete(token);
    if (prepared === undefined || prepared.mutationVersion !== this.#readVersion()) {
      return { delta: null, status: "cancelled", transition: null };
    }
    return this.#adopt(prepared.plan, beforeNotify);
  }

  public removeWithHistory(
    remove: (beforeNotify: (delta: StoreDelta) => void) => void,
  ): AppliedRemovalResult | null {
    const source = this.#readSource();
    const beforeState = this.#bandStates.capture();
    const beforeBands = {
      image: [...source.bands.image],
      content: [...source.bands.content],
      highlight: [...source.bands.highlight],
    };
    let result: AppliedRemovalResult | null = null;
    remove((delta) => {
      const transition = this.#retainRemoval(delta, beforeBands, source.bands, beforeState);
      result = Object.freeze({ delta, transition });
    });
    return result;
  }

  public publish(delta: StoreDelta, plan?: ElementMutationPlan): void {
    if (plan?.ownedHistory === undefined) {
      this.#bandStates.publish(delta);
      return;
    }
    this.#ownedHistory.set(plan.applied, plan.ownedHistory);
    this.#bandStates.publish(
      delta,
      plan.applied,
      this.#retainedReplays.has(plan) ? plan.requested : undefined,
    );
  }

  #retainRemoval(
    delta: StoreDelta,
    beforeBands: ElementMutation["bands"],
    afterBands: ElementMutation["bands"],
    beforeState: HistoryBandState,
  ): AppliedElementMutation {
    const transition = createRemovalTransition(delta, beforeBands, afterBands);
    const owned = captureOwnedMutationHistory(delta, STABLE_RELATIVE_ORDER);
    const retained = Object.freeze({
      ...transition,
      payloadBytes: transition.payloadBytes + owned.payloadBytes,
    });
    this.#ownedHistory.set(retained, owned);
    this.#bandStates.retain(retained, beforeState);
    return retained;
  }

  #replayProof(
    mutation: ElementMutation,
    replay: AppliedElementMutation | undefined,
  ): OwnedMutationReplay | undefined {
    if (replay === undefined) {
      return undefined;
    }
    const history = this.#ownedHistory.get(replay);
    if (history === undefined) {
      return undefined;
    }
    return { history, bandsTrusted: this.#bandStates.trusts(mutation, replay) };
  }
}

import type { ElementRecord, EndpointReference, StoreSliceScheduler } from "./types";
import type { ElementValidationDerivation, InkElementV1 } from "../schema/public";
import { type RenderBand, renderBandOf } from "../commands/render-bands";
import {
  assertResolvedConnections,
  connectionReferences,
  isConnectable,
} from "./records/connections";
import {
  createOwnedInitialRecordSteps,
  createOwnedValidatedInitialRecord,
  createOwnedValidatedInitialRecordSteps,
} from "./records/record-factory";

import { DocumentCapacity } from "./records/document-capacity";
import { FILE_SCHEMA_LIMITS } from "../schema/constants";
import { MutationPreparationScheduler } from "./mutations/mutation-preparation-scheduler";
import { StoreAppendBuilder } from "./store-append-builder";
import { UniformSpatialIndex } from "../spatial/index";
import { prepareRuntimeElement } from "./records/runtime-element-preparation";
import { validateRuntimeInkElementV1Steps } from "../schema/element-validation";

const MAX_HYDRATION_RECORDS_PER_SLICE = 64;
// This interval reduces clock reads; only the shared scheduler requests a handoff.
const HYDRATION_CLOCK_CHECK_INTERVAL = 8;

interface InitialRankEntry {
  readonly band: RenderBand;
  readonly rank: number;
}

export interface TimeSlicedStoreState {
  readonly bands: Record<RenderBand, string[]>;
  readonly capacity: DocumentCapacity;
  readonly elementCount: number;
  readonly index: UniformSpatialIndex<string>;
  readonly overflowCount: number;
  readonly ranks: Map<string, InitialRankEntry>;
  readonly records: Map<string, ElementRecord>;
  readonly reverseConnections: Map<string, EndpointReference[]>;
  readonly yields: number;
}

export class TimeSlicedStoreBuilder extends StoreAppendBuilder {
  readonly #bands: Record<RenderBand, string[]> = { image: [], content: [], highlight: [] };
  readonly #capacity = new DocumentCapacity();
  readonly #connected: ElementRecord[] = [];
  #cancelled = false;
  #finished = false;
  #index = new UniformSpatialIndex<string>();
  readonly #ranks = new Map<string, InitialRankEntry>();
  readonly #records = new Map<string, ElementRecord>();
  readonly #scheduler: StoreSliceScheduler;
  readonly #work: MutationPreparationScheduler;
  #yields = 0;

  public constructor(scheduler: StoreSliceScheduler) {
    super();
    this.#scheduler = scheduler;
    this.#work = new MutationPreparationScheduler({
      isCancelled: () => this.#isCancelled(),
      shouldYield: () => scheduler.shouldYield(),
      yieldControl: async () => {
        await scheduler.yieldControl();
        this.#yields += 1;
      },
    });
  }

  protected override async appendBatch(
    elements: readonly InkElementV1[],
    ownsRuntimeElements: boolean,
  ): Promise<"accepted" | "cancelled"> {
    return this.#append(elements, ownsRuntimeElements);
  }

  public appendOwnedValidatedRuntime(
    elements: readonly InkElementV1[],
    derivations: readonly ElementValidationDerivation[],
  ): Promise<"accepted" | "cancelled"> {
    if (elements.length !== derivations.length) {
      throw new TypeError("Validated element derivations are incomplete.");
    }
    return this.#append(elements, true, derivations);
  }

  async #append(
    elements: readonly InkElementV1[],
    ownsRuntimeElements: boolean,
    derivations?: readonly ElementValidationDerivation[],
  ): Promise<"accepted" | "cancelled"> {
    this.#assertOpen();
    if (derivations !== undefined) {
      return this.#appendValidatedRuntime(elements, derivations);
    }
    for (let index = 0; index < elements.length; index += 1) {
      if (this.#isCancelled()) {
        return this.#cancel();
      }
      const preparation = this.#prepareElement(elements[index]!, ownsRuntimeElements);
      // oxlint-disable-next-line no-await-in-loop -- Finish preparation before checking the next element against the same hydration state.
      const element = preparation instanceof Promise ? await preparation : preparation;
      if (element === "cancelled") {
        return this.#cancel();
      }
      if (this.#records.has(element.id)) {
        throw new RangeError(`Duplicate element ID: ${element.id}`);
      }
      const preparedRecord = this.#work.run(createOwnedInitialRecordSteps(element));
      // oxlint-disable-next-line no-await-in-loop -- Finish building the record before inserting it and advancing hydration.
      const record = preparedRecord instanceof Promise ? await preparedRecord : preparedRecord;
      if (record === "cancelled" || this.#isCancelled()) {
        return this.#cancel();
      }
      const capacityPatch = this.#capacity.prepare([], [record]);
      this.#index.insert(element.id, record.bounds);
      this.#capacity.commit(capacityPatch);
      this.#appendRecord(record);
      const continuation = yieldWhenRequested(this.#scheduler);
      if (continuation !== 0) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        this.#yields += await continuation;
      }
    }
    return this.#isCancelled() ? this.#cancel() : "accepted";
  }

  #prepareElement(
    element: InkElementV1,
    ownsRuntimeElements: boolean,
  ): InkElementV1 | "cancelled" | Promise<InkElementV1 | "cancelled"> {
    if (!ownsRuntimeElements) {
      if (element?.kind === "stroke" && element.points instanceof Float64Array) {
        throw new RangeError("Invalid element replacement: invalid-type");
      }
      return prepareRuntimeElement(element, undefined, undefined, this.#work);
    }
    return this.#work.run(this.#validateOwnedElementSteps(element));
  }

  *#validateOwnedElementSteps(element: InkElementV1): Generator<void | boolean, InkElementV1> {
    const validation = yield* validateRuntimeInkElementV1Steps(element, {}, 2048, 256);
    if (!validation.ok) {
      throw new RangeError(`Invalid runtime element: ${validation.error.code}`);
    }
    return element;
  }

  async #appendValidatedRuntime(
    elements: readonly InkElementV1[],
    derivations: readonly ElementValidationDerivation[],
  ): Promise<"accepted" | "cancelled"> {
    const records: ElementRecord[] = [];
    const batchIds = new Set<string>();
    let cheapRecordsSinceCheck = 0;
    for (let index = 0; index < elements.length; index += 1) {
      const element = elements[index]!;
      if (this.#isCancelled()) {
        return this.#cancel();
      }
      const derivation = derivations[index]!;
      const cheap = isCheapValidatedRecord(element, derivation);
      const preparation = cheap ? 0 : yieldWhenRequested(this.#scheduler);
      if (preparation !== 0) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for admission before constructing the next expensive hydration record.
        this.#yields += await preparation;
      }
      if (this.#isCancelled()) {
        return this.#cancel();
      }
      this.#reserveValidatedId(element.id, batchIds);
      const preparedRecord = this.#prepareValidatedRecord(element, derivation);
      // oxlint-disable-next-line no-await-in-loop -- Finish preparing this record before appending it to the pending index batch.
      const record = preparedRecord instanceof Promise ? await preparedRecord : preparedRecord;
      if (record === "cancelled") {
        return this.#cancel();
      }
      records.push(record);
      const commit =
        records.length >= MAX_HYDRATION_RECORDS_PER_SLICE || index === elements.length - 1;
      if (commit && !this.#commitValidatedRecords(records)) {
        return this.#cancel();
      }
      cheapRecordsSinceCheck += 1;
      if (continueCheapRecords(cheap, commit, cheapRecordsSinceCheck)) {
        continue;
      }
      cheapRecordsSinceCheck = 0;
      const continuation = yieldWhenRequested(this.#scheduler);
      if (continuation !== 0) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        this.#yields += await continuation;
      }
      if (this.#isCancelled()) {
        return this.#cancel();
      }
    }
    if (this.#isCancelled()) {
      return this.#cancel();
    }
    return "accepted";
  }

  #commitValidatedRecords(records: ElementRecord[]): boolean {
    if (this.#isCancelled()) {
      return false;
    }
    const capacityPatch = this.#capacity.prepare([], records);
    this.#index.insertMany(records.map(({ bounds, element }) => ({ bounds, id: element.id })));
    this.#capacity.commit(capacityPatch);
    for (const record of records) {
      this.#appendRecord(record);
    }
    records.length = 0;
    return true;
  }

  #prepareValidatedRecord(element: InkElementV1, derivation: ElementValidationDerivation) {
    return element.kind === "text"
      ? this.#work.run(createOwnedValidatedInitialRecordSteps(element, derivation))
      : createOwnedValidatedInitialRecord(element, derivation);
  }

  #reserveValidatedId(id: string, batchIds: Set<string>): void {
    if (this.#records.has(id) || batchIds.has(id)) {
      throw new RangeError(`Duplicate element ID: ${id}`);
    }
    batchIds.add(id);
  }

  #appendRecord(record: ElementRecord): void {
    const { element } = record;
    this.#records.set(element.id, record);
    // Targets may arrive later. Only connected records need a second visit at finalization.
    if (
      isConnectable(element) &&
      (element.startConnection !== null || element.endConnection !== null)
    ) {
      this.#connected.push(record);
    }
    const band = renderBandOf(element);
    this.#ranks.set(element.id, { band, rank: this.#bands[band].length });
    this.#bands[band].push(element.id);
  }

  public async finalize(): Promise<TimeSlicedStoreState | "cancelled"> {
    this.#assertOpen();
    this.#finished = true;
    const reverseConnections = new Map<string, EndpointReference[]>();
    const lookup = (id: string) => this.#records.get(id)?.element;
    for (const record of this.#connected) {
      if (this.#isCancelled()) {
        return this.#cancel();
      }
      assertResolvedConnections(record.element, lookup);
      for (const { reference, targetId } of connectionReferences(record.element)) {
        const references = reverseConnections.get(targetId) ?? [];
        if (references.length >= FILE_SCHEMA_LIMITS.connectedEndpointsPerTarget) {
          throw new RangeError("The per-target connected-endpoint limit was exceeded.");
        }
        if (!reverseConnections.has(targetId)) {
          reverseConnections.set(targetId, references);
        }
        references.push(Object.freeze(reference));
      }
      const continuation = yieldWhenRequested(this.#scheduler);
      if (continuation !== 0) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
        this.#yields += await continuation;
      }
    }
    if (this.#isCancelled()) {
      return this.#cancel();
    }
    this.#connected.length = 0;
    return {
      bands: this.#bands,
      capacity: this.#capacity,
      elementCount: this.#records.size,
      index: this.#index,
      overflowCount: this.#index.overflowCount,
      ranks: this.#ranks,
      records: this.#records,
      reverseConnections,
      yields: this.#yields,
    };
  }

  public cancel(): void {
    this.#cancel();
  }

  #assertOpen(): void {
    if (this.#cancelled || this.#finished) {
      throw new Error("The store builder is closed.");
    }
  }

  #cancel(): "cancelled" {
    this.#cancelled = true;
    this.#connected.length = 0;
    this.#bands.image.length = 0;
    this.#bands.content.length = 0;
    this.#bands.highlight.length = 0;
    this.#index = new UniformSpatialIndex<string>();
    this.#ranks.clear();
    this.#records.clear();
    return "cancelled";
  }

  #isCancelled(): boolean {
    return this.#cancelled || (this.#scheduler.isCancelled?.() ?? false);
  }
}

function yieldWhenRequested(scheduler: StoreSliceScheduler): 0 | Promise<1> {
  if (!scheduler.shouldYield()) {
    return 0;
  }
  return scheduler.yieldControl().then(() => 1);
}

function isCheapValidatedRecord(
  element: InkElementV1,
  derivation: ElementValidationDerivation,
): boolean {
  if (element.kind === "text") {
    return false;
  }
  return (
    element.kind !== "stroke" ||
    (derivation.strokeSampleExtrema !== undefined && element.points instanceof Float64Array)
  );
}

function continueCheapRecords(cheap: boolean, commit: boolean, count: number): boolean {
  return cheap && !commit && count < HYDRATION_CLOCK_CHECK_INTERVAL;
}

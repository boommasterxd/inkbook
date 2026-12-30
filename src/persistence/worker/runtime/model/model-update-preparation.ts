import type { DocumentExportRequest, ModelSyncRuntimeRequest, RuntimeSliceContext } from "../types";
import {
  type RuntimeStrokeSamples,
  copyElementsToRuntimeSliced,
  copySnapshotToRuntimeSliced,
} from "./runtime-elements";
import {
  captureDeltaInputSteps,
  captureSnapshotInputSteps,
} from "../../../serialization/output/serialization-input-preparation";
import type { IncrementalDocumentSerializer } from "../../../serialization/output/incremental-document-serializer";
import { RuntimeModelError } from "./runtime-model-error";
import type { StrokeSamplesV1 } from "../../../../domain/schema/public";
import { consumeSerializationSteps } from "../../../serialization/output/serialization-model-preparation";

type ModelUpdateRequest = DocumentExportRequest | ModelSyncRuntimeRequest;

/** Completed copies stay candidate-local until the model's successful confirmation. */
class CandidatePointCopies extends WeakMap<StrokeSamplesV1, RuntimeStrokeSamples> {
  readonly #pending = new Map<StrokeSamplesV1, RuntimeStrokeSamples>();
  public constructor(readonly current: WeakMap<StrokeSamplesV1, RuntimeStrokeSamples>) {
    super();
  }
  public override get(source: StrokeSamplesV1): RuntimeStrokeSamples | undefined {
    return this.#pending.get(source) ?? this.current.get(source);
  }
  public override set(source: StrokeSamplesV1, points: RuntimeStrokeSamples): this {
    this.#pending.set(source, points);
    return this;
  }
  public confirm(): void {
    for (const [source, points] of this.#pending) {
      this.current.set(source, points);
    }
    this.#pending.clear();
  }
  public discard(): void {
    this.#pending.clear();
  }
}

interface ModelUpdatePreparationOptions {
  readonly serializer: IncrementalDocumentSerializer;
  readonly request: ModelUpdateRequest;
  readonly context: RuntimeSliceContext;
  readonly pointCopies: WeakMap<StrokeSamplesV1, RuntimeStrokeSamples>;
  readonly ownsSamples: boolean;
}

export async function prepareModelUpdate(options: ModelUpdatePreparationOptions) {
  const { serializer, context } = options;
  const copies = new CandidatePointCopies(options.pointCopies);
  try {
    context.signal.throwIfAborted();
    const request = await consumeSerializationSteps(
      captureModelUpdateHeaderSteps(options.request),
      context,
    );
    const result =
      "snapshot" in request
        ? await prepareFullUpdate(request, copies, options)
        : await serializer.applyDeltaSliced(
            {
              ...request,
              ...(request.changedElements === undefined
                ? {}
                : {
                    changedElements: await copyElementsToRuntimeSliced(
                      request.changedElements,
                      context,
                      copies,
                      options.ownsSamples,
                    ),
                  }),
            },
            context,
            true,
          );
    return { result, confirm: () => copies.confirm(), discard: () => copies.discard() };
  } catch (error) {
    copies.discard();
    throw error;
  }
}

async function prepareFullUpdate(
  request: Extract<ModelUpdateRequest, { baseModelRevision: null }>,
  copies: CandidatePointCopies,
  options: ModelUpdatePreparationOptions,
) {
  if (request.snapshot.revision !== request.modelRevision) {
    throw new RuntimeModelError("revision-mismatch", false);
  }
  const candidate = await copySnapshotToRuntimeSliced(
    request.snapshot,
    options.context,
    copies,
    undefined,
    options.ownsSamples,
  );
  const reset = await options.serializer.stageRuntimeReset(candidate, options.context, true);
  return reset.ok ? reset.value(options.context) : reset;
}

function* captureModelUpdateHeaderSteps(
  source: ModelUpdateRequest,
): Generator<void, ModelUpdateRequest> {
  const request = { ...source };
  if ("snapshot" in request) {
    return { ...request, snapshot: yield* captureSnapshotInputSteps(request.snapshot) };
  }
  return yield* captureDeltaInputSteps(request);
}

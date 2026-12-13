import { DocumentModelRuntime, RuntimeModelError } from "./model/document-model";
import type {
  DocumentRuntimeObserver,
  DocumentRuntimePort,
  DocumentRuntimeRequest,
  DocumentRuntimeResult,
  DocumentRuntimeServices,
  InputAwareSliceScheduler,
  RuntimeSliceContext,
} from "./types";
import { type ExecutorIdentity, type ExportIdentity, exportIdentityKey } from "../protocol";
import {
  blocksSpeculativeWork,
  cancelsSpeculativeSceneRequest,
  isDocumentPrewarmRequest,
  isNavigationSceneRequest,
  matchesExecutorIdentity,
  matchesRequestExecutor,
  requestJobKind,
  supersedesSpeculativeSceneRequest,
} from "./request-admission";
import { runDocumentOperation, runtimeExportResult } from "./model/runtime-document-operations";
import { DocumentPrewarm } from "./model/document-prewarm";
import { InputActivityGate } from "./input-activity-gate";
import { NavigationJobSuspension } from "./navigation-job-suspension";
import { ScenePathOperation } from "./model/scene-path-operation";
import { WorkerJobQueue } from "../job-queue";
import { runtimeFailure } from "./model/runtime-model-error";
import { runtimeSliceContext } from "./slice-scheduler";

interface PendingJob {
  readonly sceneOperation?: ScenePathOperation;
  readonly abortController: AbortController;
  readonly observer: DocumentRuntimeObserver | undefined;
  readonly prepare?: (context: RuntimeSliceContext) => Promise<DocumentRuntimeRequest>;
  readonly reject: (reason: unknown) => void;
  readonly request: DocumentRuntimeRequest;
  readonly resolve: (result: DocumentRuntimeResult) => void;
}

export class DocumentWorkerRuntime implements DocumentRuntimePort {
  readonly #abortController = new AbortController();
  readonly #executor: ExecutorIdentity;
  readonly #model: DocumentModelRuntime;
  readonly #jobs = new Map<string, PendingJob>();
  readonly #queue = new WorkerJobQueue<DocumentRuntimeRequest>();
  readonly #unacknowledgedExports = new Map<string, ExportIdentity>();
  readonly #scheduler: InputAwareSliceScheduler | null;
  readonly #services: DocumentRuntimeServices;
  readonly #onTerminate: (() => void) | undefined;
  #nextJobId = 0;
  #liveInputActive = false;
  #navigationActive = false;
  readonly #navigationGate = new InputActivityGate(() => this.#navigationActive);
  readonly #navigationSuspension = new NavigationJobSuspension({
    active: () => this.#navigationActive,
    drain: this.#drainJobs.bind(this),
    queue: this.#queue,
    terminated: () => this.#terminated,
  });
  readonly #prewarm: DocumentPrewarm;
  #foreground: Promise<void> | undefined;
  #running = false;
  #terminated = false;
  #unlockPending = false;
  public constructor(
    executor: ExecutorIdentity,
    scheduler: InputAwareSliceScheduler | null = null,
    services: DocumentRuntimeServices = DEFAULT_RUNTIME_SERVICES,
    ownsTransferredSamples = false,
    onTerminate?: () => void,
  ) {
    this.#executor = executor;
    this.#scheduler = scheduler;
    this.#services = services;
    this.#onTerminate = onTerminate;
    this.#model = new DocumentModelRuntime(ownsTransferredSamples);
    this.#prewarm = new DocumentPrewarm(
      this.#model,
      (signal) => this.checkpoint(signal),
      () => this.#mayPrewarm(),
    );
  }
  public get instrumentation() {
    return {
      ...this.#model.instrumentation,
      retainedJobs: this.#jobs.size,
      queuedJobs: this.#queue.pendingCount,
      unacknowledgedExports: this.#unacknowledgedExports.size,
    };
  }
  public execute(
    request: DocumentRuntimeRequest,
    observer?: DocumentRuntimeObserver,
    prepare?: (context: RuntimeSliceContext) => Promise<DocumentRuntimeRequest>,
  ): Promise<DocumentRuntimeResult> {
    if (this.#terminated) {
      return Promise.reject(new Error("Document worker runtime is terminated."));
    }
    if (!matchesRequestExecutor(request, this.#executor)) {
      return Promise.resolve(
        runtimeFailure(request, new RuntimeModelError("stale-executor", false)),
      );
    }
    if (this.#unlockPending) {
      return Promise.resolve(runtimeFailure(request, new RuntimeModelError("queue-busy", true)));
    }
    if (supersedesSpeculativeSceneRequest(request)) {
      this.#cancelSpeculativeScenePreparation();
    }
    let sceneOperation: ScenePathOperation | undefined;
    try {
      if (request.type === "prepare-scene-paths") {
        sceneOperation = new ScenePathOperation(request);
      }
    } catch (error) {
      return Promise.resolve(runtimeFailure(request, error));
    }
    const id = `${requestJobKind(request)}:${++this.#nextJobId}`;
    return new Promise((resolve, reject) => {
      const admission = this.#queue.admit({ id, kind: requestJobKind(request), payload: request });
      if (admission !== "accepted") {
        resolve(runtimeFailure(request, new RuntimeModelError(`queue-${admission}`, true)));
        return;
      }
      if (request.type === "unlock") {
        this.#unlockPending = true;
      }
      this.#jobs.set(id, {
        ...(sceneOperation === undefined ? {} : { sceneOperation }),
        abortController: new AbortController(),
        observer,
        ...(prepare === undefined ? {} : { prepare }),
        reject,
        request,
        resolve,
      });
      this.#navigationSuspension.notify();
      this.#prewarm.interrupt();
      const { active } = this.#queue;
      if (
        blocksSpeculativeWork(request) &&
        active !== null &&
        isDocumentPrewarmRequest(active.payload)
      ) {
        const activeSignal = this.#jobs.get(active.id)?.abortController.signal;
        if (activeSignal !== undefined && !activeSignal.aborted) {
          void this.#yieldSpeculative(
            AbortSignal.any([activeSignal, this.#abortController.signal]),
          )?.catch(() => undefined);
        }
      }
      void this.#drain();
    });
  }
  public acknowledgeExport(identity: ExportIdentity, _accepted: boolean): void {
    if (!matchesExecutorIdentity(identity, this.#executor)) {
      return;
    }
    this.#unacknowledgedExports.delete(exportIdentityKey(identity));
    void this.#drain();
    this.#prewarm.schedule();
  }
  public cancelScenePreparation(identity: import("../protocol").PurposeOperationIdentity): void {
    for (const [id, job] of this.#jobs) {
      if (job.request.type !== "prepare-scene-paths") {
        continue;
      }
      const candidate = job.request.identity;
      if (
        candidate.sessionId === identity.sessionId &&
        candidate.workerEpoch === identity.workerEpoch &&
        candidate.operationId === identity.operationId &&
        candidate.purpose === identity.purpose
      ) {
        this.#abortScenePreparation(id, job);
      }
    }
  }

  public retargetScenePreparation(
    identity: import("../protocol").PurposeOperationIdentity,
    ids: readonly string[],
  ): void {
    for (const job of this.#jobs.values()) {
      if (job.sceneOperation?.matches(identity)) {
        job.sceneOperation.retarget(ids);
      }
    }
  }
  public requestPrewarm(): void {
    if (this.#terminated) {
      return;
    }
    this.#prewarm.request();
  }
  public checkpoint(signal: AbortSignal): Promise<void> | undefined {
    signal.throwIfAborted();
    const pending = this.#scheduler?.checkpoint(
      signal === this.#abortController.signal
        ? signal
        : AbortSignal.any([signal, this.#abortController.signal]),
    );
    if (pending !== undefined) {
      return pending.then(() => signal.throwIfAborted());
    }
    signal.throwIfAborted();
    return undefined;
  }
  public setSchedulingProfile(sliceMilliseconds: number, frameIntervalMilliseconds: number): void {
    this.#scheduler?.setSchedulingProfile?.(sliceMilliseconds, frameIntervalMilliseconds);
  }
  public setLiveInputActive(active: boolean): void {
    this.#liveInputActive = active;
    if (active) {
      this.#cancelSpeculativeScenePreparation();
    }
    this.#scheduler?.setLiveInputActive?.(active);
    if (!active) {
      this.#prewarm.schedule();
    }
  }
  public setNavigationActive(active: boolean): void {
    this.#navigationActive = active;
    this.#navigationSuspension.notify();
    if (active) {
      this.#cancelSpeculativeScenePreparation(true);
    }
    if (!active) {
      this.#navigationGate.notifyInactive();
      void this.#drain();
      this.#prewarm.schedule();
    }
  }

  #cancelSpeculativeScenePreparation(keepNavigationReserve = false): void {
    for (const [id, job] of this.#jobs) {
      if (cancelsSpeculativeSceneRequest(job.request, keepNavigationReserve)) {
        this.#abortScenePreparation(id, job);
      }
    }
  }

  #abortScenePreparation(id: string, job: PendingJob): void {
    job.abortController.abort();
    if (!this.#queue.cancelPendingRequired(id)) {
      return;
    }
    this.#jobs.delete(id);
    job.resolve(runtimeFailure(job.request, new Error("Scene preparation was cancelled.")));
  }

  public terminate(): void {
    if (this.#terminated) {
      return;
    }
    this.#terminated = true;
    this.#abortController.abort();
    this.#queue.clearPending();
    for (const job of this.#jobs.values()) {
      job.reject(new Error("Document worker runtime terminated."));
    }
    this.#jobs.clear();
    this.#model.clear();
    this.#unacknowledgedExports.clear();
    this.#prewarm.clear();
    this.#onTerminate?.();
  }

  readonly #eligibleJob = (job: import("../protocol").WorkerJob<DocumentRuntimeRequest>): boolean =>
    (!this.#navigationActive ||
      this.#jobs.get(job.id)?.abortController.signal.aborted === true ||
      isNavigationSceneRequest(job.payload)) &&
    (!isDocumentPrewarmRequest(job.payload) || !this.#hasProtectedJobs());

  async #drain(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    await this.#drainJobs(this.#eligibleJob);
    this.#running = false;
    if (!this.#terminated && this.#queue.startNext(this.#eligibleJob) !== null) {
      void this.#drain();
    }
    this.#prewarm.schedule();
  }

  async #drainJobs(
    eligible: (job: import("../protocol").WorkerJob<DocumentRuntimeRequest>) => boolean,
  ): Promise<void> {
    while (!this.#terminated) {
      const active = this.#queue.startNext(eligible);
      if (active === null) {
        break;
      }
      const pending = this.#jobs.get(active.id);
      if (pending === undefined) {
        break;
      }
      const signal = AbortSignal.any([
        this.#abortController.signal,
        pending.abortController.signal,
      ]);
      let result: DocumentRuntimeResult;
      try {
        signal.throwIfAborted();
        const execution =
          this.#scheduler === null
            ? this.#run(pending, signal)
            : this.#scheduler.run(
                (jobSignal) => this.#run(pending, jobSignal),
                signal,
                isNavigationSceneRequest(pending.request) ? "frame" : undefined,
              );
        // oxlint-disable-next-line no-await-in-loop -- The active queue slot owns the model until execution completes.
        result = await execution;
      } catch (error) {
        result = runtimeFailure(pending.request, error);
      }
      while (isDocumentPrewarmRequest(pending.request) && this.#foreground !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- The queue slot must stay suspended until foreground work settles.
        await this.#foreground.catch(() => undefined);
      }
      if (signal.aborted) {
        result = runtimeFailure(pending.request, signal.reason);
      }
      if (!this.#terminated) {
        pending.resolve(result);
      }
      this.#jobs.delete(active.id);
      this.#queue.complete(active.id, eligible);
      if (pending.request.type === "unlock") {
        this.#unlockPending = false;
      }
    }
  }

  #hasProtectedJobs(): boolean {
    return [...this.#jobs.values()].some((job) => blocksSpeculativeWork(job.request));
  }

  #yieldSpeculative(signal: AbortSignal): Promise<void> | undefined {
    if (this.#foreground !== undefined) {
      return this.#foreground;
    }
    if (!this.#hasProtectedJobs()) {
      return undefined;
    }
    signal.throwIfAborted();
    this.#queue.suspendActive();
    this.#foreground = this.#settleForeground(signal);
    return this.#foreground;
  }

  async #settleForeground(signal: AbortSignal): Promise<void> {
    try {
      do {
        const navigation = this.#navigationGate.waitUntilInactive(signal);
        if (navigation !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- Foreground jobs wait while navigation owns the slot.
          await navigation;
        }
        // oxlint-disable-next-line no-await-in-loop -- Finish draining admitted jobs before checking for newly protected work.
        await this.#drainJobs(
          (job) => !isDocumentPrewarmRequest(job.payload) && this.#eligibleJob(job),
        );
      } while (!this.#terminated && this.#hasProtectedJobs());
    } finally {
      this.#foreground = undefined;
      if (!this.#terminated) {
        this.#queue.resumeActive();
      }
    }
    signal.throwIfAborted();
  }

  async #run(job: PendingJob, signal: AbortSignal): Promise<DocumentRuntimeResult> {
    let { request } = job;
    const { observer } = job;
    while (isDocumentPrewarmRequest(request) && this.#foreground !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Prewarming must wait for each foreground owner before accessing the model.
      await this.#foreground.catch(() => undefined);
    }
    signal.throwIfAborted();
    const sliceContext = runtimeSliceContext(
      this.#scheduler,
      signal,
      request,
      () =>
        (!isNavigationSceneRequest(request)
          ? this.#navigationSuspension.wait(signal)
          : undefined) ??
        (isDocumentPrewarmRequest(request) ? this.#yieldSpeculative(signal) : undefined),
    );
    if (job.prepare !== undefined) {
      request = await job.prepare(sliceContext!);
      signal.throwIfAborted();
      if (!matchesRequestExecutor(request, this.#executor)) {
        throw new RuntimeModelError("stale-executor", false);
      }
    }
    if (request.type === "prepare-scene-paths") {
      return this.#prepareScenePaths(request, sliceContext, signal, observer);
    }
    if (request.type !== "export-full" && request.type !== "export-incremental") {
      return runDocumentOperation(this.#model, request, sliceContext, observer, signal, () =>
        this.#services.createId(),
      );
    }
    const scheduler = this.#scheduler;
    const result = await this.#model.export(request, scheduler === null ? undefined : sliceContext);
    if (result.ok) {
      this.#unacknowledgedExports.clear();
      this.#unacknowledgedExports.set(exportIdentityKey(request), request);
    }
    return runtimeExportResult(request, result);
  }

  async #prepareScenePaths(
    request: Extract<DocumentRuntimeRequest, { type: "prepare-scene-paths" }>,
    context: RuntimeSliceContext | undefined,
    signal: AbortSignal,
    observer: DocumentRuntimeObserver | undefined,
  ): Promise<DocumentRuntimeResult> {
    const operation = [...this.#jobs.values()].find(
      (job) => job.request === request,
    )?.sceneOperation;
    if (request.streamProgress === true && observer?.scenePaths === undefined) {
      throw new TypeError("Scene progress requires an observer.");
    }
    return {
      basisRevision: request.basisRevision,
      identity: request.identity,
      paths: await this.#model.prepareScenePaths(
        request,
        context ?? {
          checkpoint: () => undefined,
          signal,
        },
        operation === undefined
          ? undefined
          : {
              operation,
              ...(request.streamProgress !== true || observer?.scenePaths === undefined
                ? {}
                : {
                    publish: async (paths, publicationSignal) => {
                      while (isDocumentPrewarmRequest(request) && this.#foreground !== undefined) {
                        // oxlint-disable-next-line no-await-in-loop -- Speculative batches publish only after foreground owners settle.
                        await this.#foreground.catch(() => undefined);
                      }
                      publicationSignal.throwIfAborted();
                      return observer.scenePaths!(
                        {
                          basisRevision: request.basisRevision,
                          identity: request.identity,
                          paths,
                          type: "prepare-scene-paths-success",
                        },
                        publicationSignal,
                      );
                    },
                  }),
            },
      ),
      type: "prepare-scene-paths-success",
    };
  }
  #mayPrewarm(): boolean {
    return (
      !this.#terminated &&
      !this.#liveInputActive &&
      !this.#navigationActive &&
      !this.#running &&
      this.#unacknowledgedExports.size === 0 &&
      this.#queue.active === null &&
      this.#queue.pendingCount === 0
    );
  }
}

const DEFAULT_RUNTIME_SERVICES: DocumentRuntimeServices = Object.freeze({
  createId: () => crypto.randomUUID(),
});

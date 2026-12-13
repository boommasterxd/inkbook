import type {
  BridgeControl,
  BridgeRequest,
  BridgeScenePaths,
  BridgeSuccess,
  BridgeUnlockBatch,
} from "./bridge-messages";
import { DEFAULT_REQUEST_TIMEOUT_MS, RequestWatchdog } from "./request-timeout";
import type {
  DocumentRuntimeObserver,
  DocumentRuntimePort,
  DocumentRuntimeRequest,
  DocumentRuntimeResult,
} from "../types";
import type {
  PendingBridgeRequest,
  WorkerBridgeEndpoint,
  WorkerDocumentRuntimePortOptions,
  WorkerRuntimeFailure,
} from "./worker-bridge-contracts";
import {
  acknowledgePathBatch,
  cancelSpeculativeScenePreparations,
  controlScenePreparation as controlScene,
} from "./scene-bridge-control";
import { decodeRuntimeResultChunked, encodeRuntimeRequestChunked } from "../wire/wire-codec";
import { isBridgeResponse, workerEventErrorName } from "./bridge-response-validation";
import { isWorkerRequestPaused, supersedesSpeculativeSceneRequest } from "../request-admission";
import type { ExportIdentity } from "../../protocol";
import { ExportReceipts } from "./export-receipts";
import { InputActivityGate } from "../input-activity-gate";
import { ModelPointReferences } from "./model-point-references";
import { ScenePathReceiver } from "./scene-path-receiver";
import { SchedulingProfilePublisher } from "./scheduling-profile-publisher";
import type { WorkScheduler } from "../../../../domain/scheduling/work-scheduler";
import { adoptUnlockBatch } from "./unlock-batch-receiver";
import { createMainThreadRequestCheckpoint } from "../slice-scheduler";
import { createPendingRequest } from "./pending-request";
import { validUnlockCompletion } from "./request-result-validation";
export type {
  WorkerBridgeEndpoint,
  WorkerRuntimeFailure,
  WorkerDocumentRuntimePortOptions,
} from "./worker-bridge-contracts";
export class WorkerDocumentRuntimePort implements DocumentRuntimePort {
  readonly #endpoint: WorkerBridgeEndpoint;
  readonly #pointReferences = new ModelPointReferences();
  readonly #onExecutorFailure: ((failure: WorkerRuntimeFailure) => void) | undefined;
  readonly #pending = new Map<number, PendingBridgeRequest>();
  readonly #exportReceipts: ExportReceipts;
  readonly #createWatchdog: (callback: () => void) => RequestWatchdog;
  readonly #workScheduler: WorkScheduler;
  readonly #inputGate = new InputActivityGate(() => this.#liveInputActive);
  readonly #navigationGate = new InputActivityGate(() => this.#navigationActive);
  readonly #unsubscribeSchedulingProfile: (() => void) | undefined;
  readonly #schedulingProfile: SchedulingProfilePublisher;
  #failureReported = false;
  #liveInputActive = false;
  #navigationActive = false;
  #nextRequestId = 0;
  #terminated = false;

  public constructor(
    createWorker: () => WorkerBridgeEndpoint,
    options: WorkerDocumentRuntimePortOptions,
  ) {
    const timeout = options.requestTimeoutMilliseconds ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!(timeout > 0) || !Number.isFinite(timeout)) {
      throw new RangeError("requestTimeoutMilliseconds must be a positive finite number.");
    }
    const timeoutNow = options.requestTimeoutNow ?? (() => options.workScheduler.now());
    const scheduleTimeout = options.scheduleRequestTimeout;
    this.#createWatchdog = (callback) =>
      new RequestWatchdog(callback, timeout, timeoutNow, scheduleTimeout);
    this.#workScheduler = options.workScheduler;
    this.#onExecutorFailure = options.onExecutorFailure;
    this.#endpoint = createWorker();
    this.#exportReceipts = new ExportReceipts(this.#endpoint);
    this.#schedulingProfile = new SchedulingProfilePublisher(
      this.#endpoint,
      this.#workScheduler,
      options.frameIntervalMilliseconds,
    );
    this.#endpoint.addEventListener("message", this.#onMessage);
    this.#endpoint.addEventListener("error", this.#onError);
    this.#unsubscribeSchedulingProfile = options.subscribeSchedulingProfile?.(() =>
      this.notifySchedulingProfileChanged(),
    );
  }

  public execute(
    request: DocumentRuntimeRequest,
    observer?: DocumentRuntimeObserver,
  ): Promise<DocumentRuntimeResult> {
    if (ScenePathReceiver.needsObserver(request, observer)) {
      return Promise.reject(new TypeError("Scene progress requires an observer."));
    }
    if (this.#terminated) {
      return Promise.reject(new Error("Document worker port is terminated."));
    }
    const requestId = ++this.#nextRequestId;
    return new Promise((resolve, reject) => {
      try {
        if (supersedesSpeculativeSceneRequest(request)) {
          cancelSpeculativeScenePreparations(this.#endpoint, this.#pending);
        }
      } catch {
        this.#failExecutor("error", request, "dispatch");
        reject(new Error("Document worker request dispatch failed."));
        return;
      }
      const pending = createPendingRequest(request, observer, resolve, reject);
      this.#pending.set(requestId, pending);
      void this.#dispatch(requestId, pending.request, pending);
    });
  }

  public requestPrewarm(): void {
    if (this.#terminated) {
      return;
    }
    try {
      this.#publishSchedulingProfile();
      const message: BridgeControl = {
        action: "prewarm",
        type: "inkbook-worker-control",
      };
      this.#endpoint.postMessage(message, []);
    } catch {
      this.#failExecutor("error", undefined, "dispatch");
    }
  }
  public cancelScenePreparation(identity: import("../../protocol").PurposeOperationIdentity): void {
    if (this.#terminated) {
      return;
    }
    controlScene(this.#endpoint, this.#pending, identity, undefined, this.#onControlFailure);
  }

  public notifySchedulingProfileChanged(): void {
    if (this.#terminated) {
      return;
    }
    try {
      this.#publishSchedulingProfile();
    } catch {
      this.#failExecutor("error", undefined, "dispatch");
    }
  }

  public retargetScenePreparation(
    identity: import("../../protocol").PurposeOperationIdentity,
    ids: readonly string[],
  ): void {
    if (this.#terminated) {
      return;
    }
    controlScene(this.#endpoint, this.#pending, identity, ids, this.#onControlFailure);
  }

  public acknowledgeExport(identity: ExportIdentity, accepted: boolean): void {
    this.#exportReceipts.acknowledge(identity, accepted);
  }

  public setLiveInputActive(active: boolean): void {
    if (this.#liveInputActive === active) {
      return;
    }
    this.#liveInputActive = active;
    for (const pending of this.#pending.values()) {
      this.#updateRequestGate(pending);
    }
    if (!active) {
      this.#inputGate.notifyInactive();
    }
    if (!this.#terminated) {
      try {
        if (active) {
          cancelSpeculativeScenePreparations(this.#endpoint, this.#pending);
        }
        this.#publishSchedulingProfile();
        const message: BridgeControl = {
          action: "set-live-input",
          active,
          type: "inkbook-worker-control",
        };
        this.#endpoint.postMessage(message, []);
      } catch {
        this.#failExecutor("error", undefined, "dispatch");
      }
    }
  }

  public setNavigationActive(active: boolean): void {
    if (this.#terminated || this.#navigationActive === active) {
      return;
    }
    this.#navigationActive = active;
    for (const pending of this.#pending.values()) {
      this.#updateRequestGate(pending);
    }
    if (!active) {
      this.#navigationGate.notifyInactive();
    }
    try {
      if (active) {
        cancelSpeculativeScenePreparations(this.#endpoint, this.#pending, true);
      }
      const message: BridgeControl = {
        action: "set-navigation",
        active,
        type: "inkbook-worker-control",
      };
      this.#endpoint.postMessage(message, []);
    } catch {
      this.#failExecutor("error", undefined, "dispatch");
    }
  }

  public terminate(): void {
    if (this.#terminated) {
      return;
    }
    this.#exportReceipts.rejectPending();
    this.#close();
  }

  readonly #onMessage = (event: MessageEvent<unknown>): void => {
    if (!isBridgeResponse(event.data)) {
      return;
    }
    const pending = this.#pending.get(event.data.requestId);
    if (pending === undefined) {
      if (event.data.type === "inkbook-worker-result") {
        this.#exportReceipts.acknowledgeMessage(event.data, false);
      }
      return;
    }
    if (event.data.type === "inkbook-worker-unlock-batch") {
      this.#adoptUnlockBatch(event.data, pending);
      return;
    }
    if (event.data.type === "inkbook-worker-scene-paths") {
      this.#adoptScenePaths(event.data, pending);
      return;
    }
    if (event.data.type === "inkbook-worker-error") {
      this.#settlePending(event.data.requestId, pending);
      pending.reject(new Error(event.data.code));
      this.#failExecutor("error", pending.request, event.data.phase ?? "host-execution");
      return;
    }
    if (pending.resultAdoptionPending || pending.sceneReceiver.waiting) {
      this.#settlePending(event.data.requestId, pending);
      pending.reject(new Error("Document worker returned an invalid result."));
      this.#failExecutor("protocol", pending.request, "adoption");
      return;
    }
    pending.resultAdoptionPending = true;
    void this.#adoptResult(event.data, pending);
  };

  readonly #onError = (event?: unknown): void =>
    this.#failExecutor("error", undefined, "worker-event", workerEventErrorName(event));
  readonly #onControlFailure = (): void => this.#failExecutor("error", undefined, "dispatch");

  async #dispatch(
    requestId: number,
    request: DocumentRuntimeRequest,
    pending: PendingBridgeRequest,
  ): Promise<void> {
    try {
      if (request.type === "unlock") {
        this.#pointReferences.clear();
      }
      const checkpoint = this.#createMainThreadCheckpoint(pending);
      const admission = checkpoint();
      if (admission !== undefined) {
        await admission;
      }
      const encoded = await encodeRuntimeRequestChunked(request, {
        checkpoint,
        signal: pending.abortController.signal,
        reusePoints: this.#pointReferences.encoder(request),
      });
      const publicationAdmission = checkpoint();
      if (publicationAdmission !== undefined) {
        await publicationAdmission;
      }
      pending.abortController.signal.throwIfAborted();
      this.#publishSchedulingProfile();
      pending.watchdog = this.#createWatchdog(() => this.#timeoutRequest(requestId, pending));
      pending.cancelTimeout = () => pending.watchdog?.cancel();
      this.#updateRequestGate(pending);
      this.#endpoint.postMessage(
        {
          request: encoded.value,
          requestId,
          type: "inkbook-worker-request",
        } satisfies BridgeRequest,
        [...encoded.transfer],
      );
      if (
        request.type === "prepare-scene-paths" &&
        pending.sceneReceiver.retainedIds !== undefined
      ) {
        this.retargetScenePreparation(request.identity, pending.sceneReceiver.retainedIds);
      }
    } catch {
      if (this.#pending.get(requestId) !== pending) {
        return;
      }
      this.#settlePending(requestId, pending);
      pending.reject(new Error("Document worker request dispatch failed."));
      this.#failExecutor("error", pending.request, "dispatch");
    }
  }

  async #adoptResult(message: BridgeSuccess, pending: PendingBridgeRequest): Promise<void> {
    try {
      const decodeCheckpoint = this.#createMainThreadCheckpoint(pending);
      const admission = decodeCheckpoint();
      if (admission !== undefined) {
        await admission;
      }
      const result = await decodeRuntimeResultChunked(message.result, {
        checkpoint: decodeCheckpoint,
        signal: pending.abortController.signal,
      });
      const verificationAdmission = decodeCheckpoint();
      if (verificationAdmission !== undefined) {
        await verificationAdmission;
      }
      await pending.sceneReceiver.validateResult(pending.request, result, {
        checkpoint: decodeCheckpoint,
        signal: pending.abortController.signal,
      });
      if (!validUnlockCompletion(result, pending)) {
        throw new Error("Unlock batch counts do not match the terminal result.");
      }
      if (this.#pending.get(message.requestId) !== pending) {
        return;
      }
      this.#exportReceipts.retain(message);
      this.#settlePending(message.requestId, pending);
      this.#pointReferences.accept(pending.request, result);
      pending.resolve(result);
    } catch {
      if (this.#pending.get(message.requestId) !== pending) {
        return;
      }
      this.#exportReceipts.acknowledgeMessage(message, false);
      this.#settlePending(message.requestId, pending);
      pending.reject(new Error("Document worker returned an invalid result."));
      this.#failExecutor("protocol", pending.request, "adoption");
    }
  }

  #adoptUnlockBatch(message: BridgeUnlockBatch, pending: PendingBridgeRequest): void {
    adoptUnlockBatch(
      message,
      pending,
      this.#endpoint,
      this.#pointReferences,
      () => this.#isPending(message.requestId, pending),
      () => this.#finishBatch(message, pending),
    );
  }

  #adoptScenePaths(message: BridgeScenePaths, pending: PendingBridgeRequest): void {
    const checkpoint = this.#createMainThreadCheckpoint(pending);
    void pending.sceneReceiver
      .adopt(message, pending.request, pending.observer, pending.abortController.signal, checkpoint)
      .then(
        () => {
          if (this.#isPending(message.requestId, pending)) {
            acknowledgePathBatch(this.#endpoint, message, true);
          }
        },
        () => {
          if (!this.#isPending(message.requestId, pending)) {
            return;
          }
          acknowledgePathBatch(this.#endpoint, message, false);
          this.#settlePending(message.requestId, pending);
          pending.reject(new Error("Document worker scene path adoption failed."));
          this.#failExecutor("protocol", pending.request, "adoption");
        },
      );
  }

  #finishBatch(message: BridgeUnlockBatch, pending: PendingBridgeRequest): void {
    if (!this.#isPending(message.requestId, pending)) {
      return;
    }
    acknowledgePathBatch(this.#endpoint, message, false);
    this.#settlePending(message.requestId, pending);
    pending.reject(new Error("Document worker unlock batch adoption failed."));
    this.#failExecutor("protocol", pending.request, "adoption");
  }

  #isPending(requestId: number, pending: PendingBridgeRequest): boolean {
    return this.#pending.get(requestId) === pending && !pending.abortController.signal.aborted;
  }

  #settlePending(requestId: number, pending: PendingBridgeRequest): void {
    this.#pending.delete(requestId);
    pending.cancelTimeout?.();
    pending.cancelTimeout = undefined;
    pending.abortController.abort();
  }

  #rejectAll(): void {
    for (const pending of this.#pending.values()) {
      pending.cancelTimeout?.();
      pending.cancelTimeout = undefined;
      pending.abortController.abort();
      pending.reject(new Error("Document worker failed."));
    }
    this.#pending.clear();
  }

  #timeoutRequest(requestId: number, pending: PendingBridgeRequest): void {
    if (this.#pending.get(requestId) !== pending) {
      return;
    }
    this.#settlePending(requestId, pending);
    pending.reject(new Error("Document worker request timed out."));
    this.#failExecutor("timeout", pending.request, "timeout");
  }

  #failExecutor(
    kind: WorkerRuntimeFailure["kind"],
    request?: DocumentRuntimeRequest,
    phase: WorkerRuntimeFailure["phase"] = "worker-event",
    errorName?: WorkerRuntimeFailure["errorName"],
  ): void {
    if (!this.#terminated) {
      this.#close();
    }
    if (this.#failureReported) {
      return;
    }
    this.#failureReported = true;
    this.#onExecutorFailure?.({
      kind,
      phase,
      ...(request === undefined ? {} : { request }),
      ...(errorName === undefined ? {} : { errorName }),
    });
  }

  #close(): void {
    this.#terminated = true;
    this.#exportReceipts.clear();
    this.#endpoint.removeEventListener("message", this.#onMessage);
    this.#endpoint.removeEventListener("error", this.#onError);
    this.#unsubscribeSchedulingProfile?.();
    this.#endpoint.terminate();
    this.#pointReferences.clear();
    this.#rejectAll();
    this.#inputGate.notifyInactive();
    this.#navigationGate.notifyInactive();
  }

  #createMainThreadCheckpoint(requestState: PendingBridgeRequest): () => Promise<void> | undefined {
    const { signal } = requestState.abortController;
    return createMainThreadRequestCheckpoint(
      {
        inputGate: this.#inputGate,
        navigationGate: this.#navigationGate,
        scheduler: this.#workScheduler,
        waitForAdmission: (pending) => requestState.watchdog?.waitForAdmission(pending) ?? pending,
      },
      signal,
      requestState.request,
    );
  }
  #updateRequestGate(pending: PendingBridgeRequest): void {
    pending.watchdog?.setGatePaused(
      isWorkerRequestPaused(pending.request, this.#liveInputActive, this.#navigationActive),
    );
  }
  #publishSchedulingProfile(): void {
    if (!this.#terminated) {
      this.#schedulingProfile.publish();
    }
  }
}

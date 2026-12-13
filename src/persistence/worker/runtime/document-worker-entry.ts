import { type WorkerHostEndpoint, attachDocumentWorkerHost } from "./bridge/worker-host";
import { createProductionDocumentRuntime } from "./production-document-runtime";
import { createWorkerWorkScheduler } from "./worker-work-scheduler";

export interface DocumentWorkerBootstrap {
  readonly frameIntervalMilliseconds: number;
  readonly sessionId: string;
  readonly sliceMilliseconds: number;
  readonly type: "inkbook-worker-bootstrap";
  readonly workerEpoch: number;
}

const endpoint = self;
if (!isWorkerEndpoint(endpoint)) {
  throw new TypeError("The document runtime requires a dedicated worker endpoint.");
}

const bootstrap = (event: MessageEvent<unknown>): void => {
  if (!isBootstrap(event.data)) {
    return;
  }
  endpoint.removeEventListener("message", bootstrap);
  const scheduling = createWorkerWorkScheduler(event.data);
  attachDocumentWorkerHost(
    endpoint,
    createProductionDocumentRuntime(
      {
        sessionId: event.data.sessionId,
        workerEpoch: event.data.workerEpoch,
      },
      scheduling,
    ),
  );
};

endpoint.addEventListener("message", bootstrap);

function isWorkerEndpoint(scope: unknown): scope is WorkerHostEndpoint {
  return (
    typeof scope === "object" &&
    scope !== null &&
    "importScripts" in scope &&
    typeof scope.importScripts === "function" &&
    "postMessage" in scope &&
    typeof scope.postMessage === "function" &&
    "addEventListener" in scope &&
    typeof scope.addEventListener === "function" &&
    "removeEventListener" in scope &&
    typeof scope.removeEventListener === "function" &&
    "setTimeout" in scope &&
    typeof scope.setTimeout === "function" &&
    "clearTimeout" in scope &&
    typeof scope.clearTimeout === "function"
  );
}

function isBootstrap(value: unknown): value is DocumentWorkerBootstrap {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "inkbook-worker-bootstrap" &&
    "sessionId" in value &&
    typeof value.sessionId === "string" &&
    value.sessionId.length > 0 &&
    "workerEpoch" in value &&
    Number.isSafeInteger(value.workerEpoch) &&
    "sliceMilliseconds" in value &&
    typeof value.sliceMilliseconds === "number" &&
    Number.isFinite(value.sliceMilliseconds) &&
    value.sliceMilliseconds > 0 &&
    "frameIntervalMilliseconds" in value &&
    typeof value.frameIntervalMilliseconds === "number" &&
    Number.isFinite(value.frameIntervalMilliseconds) &&
    value.frameIntervalMilliseconds > 0
  );
}

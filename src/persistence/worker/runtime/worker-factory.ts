import {
  type EmbeddedSourceWindow,
  decodeEmbeddedSource,
  isEmbeddedSourceWindow,
} from "./embedded-source";
import {
  type WorkerBridgeEndpoint,
  WorkerDocumentRuntimePort,
  type WorkerDocumentRuntimePortOptions,
} from "./bridge/worker-bridge";
import { DOCUMENT_WORKER_GZIP } from "./worker-source";
import type { DocumentRuntimePort } from "./types";
import type { DocumentWorkerBootstrap } from "./document-worker-entry";

export interface WorkerWindow extends EmbeddedSourceWindow {
  readonly URL: {
    createObjectURL(object: Blob): string;
    revokeObjectURL(url: string): void;
  };
  readonly Worker: new (scriptURL: string | URL, options?: WorkerOptions) => WorkerBridgeEndpoint;
}

class OwnedWorkerEndpoint implements WorkerBridgeEndpoint {
  readonly #endpoint: WorkerBridgeEndpoint;
  readonly #releaseUrl: () => void;
  #terminated = false;

  public constructor(endpoint: WorkerBridgeEndpoint, releaseUrl: () => void) {
    this.#endpoint = endpoint;
    this.#releaseUrl = releaseUrl;
  }

  public addEventListener(
    ...[type, listener]: ["error", () => void] | ["message", (event: MessageEvent<unknown>) => void]
  ): void {
    if (type === "error") {
      this.#endpoint.addEventListener(type, listener);
    } else {
      this.#endpoint.addEventListener(type, listener);
    }
  }

  public postMessage(message: unknown, transfer?: Transferable[]): void {
    this.#endpoint.postMessage(message, transfer);
  }

  public removeEventListener(
    ...[type, listener]: ["error", () => void] | ["message", (event: MessageEvent<unknown>) => void]
  ): void {
    if (type === "error") {
      this.#endpoint.removeEventListener(type, listener);
    } else {
      this.#endpoint.removeEventListener(type, listener);
    }
  }

  public terminate(): void {
    if (this.#terminated) {
      return;
    }
    this.#terminated = true;
    this.#endpoint.terminate();
    this.#releaseUrl();
  }
}

/** Share only immutable script bytes across isolated models in one import dialog. */
export function createBatchRuntimeFactory(owningWindow: Window) {
  let script: Blob | undefined;
  return async (sessionId: string, options: WorkerDocumentRuntimePortOptions) => {
    const owner = requireWorkerWindow(owningWindow);
    script ??= await documentWorkerScript(owner);
    return startDocumentWorker(sessionId, 1, { owner, script }, options);
  };
}

async function documentWorkerScript(owner: WorkerWindow): Promise<Blob> {
  const source = await decodeEmbeddedSource(DOCUMENT_WORKER_GZIP, owner);
  return new owner.Blob([source], { type: "text/javascript" });
}

export async function createDocumentRuntime(
  sessionId: string,
  workerEpoch: number,
  owningWindow: Window | WorkerWindow,
  options: WorkerDocumentRuntimePortOptions,
): Promise<DocumentRuntimePort> {
  const owner = requireWorkerWindow(owningWindow);
  return startDocumentWorker(
    sessionId,
    workerEpoch,
    { owner, script: await documentWorkerScript(owner) },
    options,
  );
}

function startDocumentWorker(
  sessionId: string,
  workerEpoch: number,
  { owner: workerWindow, script }: { owner: WorkerWindow; script: Blob },
  options: WorkerDocumentRuntimePortOptions,
): DocumentRuntimePort {
  let objectUrl: string | undefined;
  let endpoint: OwnedWorkerEndpoint | undefined;
  try {
    objectUrl = workerWindow.URL.createObjectURL(script);
    const worker = new workerWindow.Worker(objectUrl, {
      name: "inkbook-document-worker",
    });
    const workerUrl = objectUrl;
    endpoint = new OwnedWorkerEndpoint(worker, () => {
      workerWindow.URL.revokeObjectURL(workerUrl);
    });
    const sliceMilliseconds = options.workScheduler.budgetMs();
    const frameIntervalMilliseconds = options.frameIntervalMilliseconds();
    if (!Number.isFinite(frameIntervalMilliseconds) || frameIntervalMilliseconds <= 0) {
      throw new RangeError("frameIntervalMilliseconds must be positive and finite.");
    }
    const bootstrap: DocumentWorkerBootstrap = {
      frameIntervalMilliseconds,
      sessionId,
      sliceMilliseconds,
      type: "inkbook-worker-bootstrap",
      workerEpoch,
    };
    endpoint.postMessage(bootstrap, []);
    const ownedEndpoint = endpoint;
    return new WorkerDocumentRuntimePort(() => ownedEndpoint, options);
  } catch (error) {
    if (endpoint !== undefined) {
      endpoint.terminate();
    } else if (objectUrl !== undefined) {
      workerWindow.URL.revokeObjectURL(objectUrl);
    }
    throw error;
  }
}

function requireWorkerWindow(value: unknown): WorkerWindow {
  if (!isWorkerWindow(value)) {
    throw new Error("The owning window does not provide the Worker and Blob URL APIs.");
  }
  return value;
}

function isWorkerWindow(value: unknown): value is WorkerWindow {
  return (
    isEmbeddedSourceWindow(value) &&
    "Worker" in value &&
    typeof value.Worker === "function" &&
    "URL" in value &&
    (typeof value.URL === "object" || typeof value.URL === "function") &&
    value.URL !== null &&
    "createObjectURL" in value.URL &&
    typeof value.URL.createObjectURL === "function" &&
    "revokeObjectURL" in value.URL &&
    typeof value.URL.revokeObjectURL === "function"
  );
}

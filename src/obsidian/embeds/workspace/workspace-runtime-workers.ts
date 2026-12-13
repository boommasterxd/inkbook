import {
  DocumentWorkerRuntime,
  GestureAwareSliceScheduler,
  createDocumentRuntime,
} from "../../../persistence/worker/runtime/public";
import {
  FRAME_WORK_SHARE,
  type FrameCancellation,
  SchedulerDisposedError,
  type WorkPriority,
  type WorkScheduler,
} from "../../../domain/scheduling/work-scheduler";
import type { FileManager, Vault } from "obsidian";
import {
  type WindowTimeoutHandle,
  clearWindowTimeout,
  isWindowTimeoutHandle,
} from "./workspace-runtime-lifecycle";
import type { DocumentRuntimeFactories } from "../document-session/document-model-port";
import { VaultDocumentSessionFactory } from "../document-session/vault-document-session-factory";
import type { VaultDocumentSessionHooks } from "../document-session/vault-document-recovery";
import type { WorkerRuntimeFailure } from "../../../persistence/worker/runtime/bridge/worker-bridge-contracts";
import type { WorkspaceRefreshProfiles } from "./workspace-refresh-profiles";
import { createWindowSchedulerForwarding } from "../../performance/window-scheduler-forwarding";
import { prepareNativeTextInkBounds } from "../../text/native-text-ink-bounds";

interface WorkspaceRuntimeWindowPorts {
  readonly fallbackWindow: () => Window | undefined;
  readonly owningWindow: (documentId: string) => Window;
  readonly ownerWindowVersion: () => number;
  readonly workScheduler: (ownerWindow: Window) => WorkScheduler;
  readonly subscribeSchedulingProfile: (listener: () => void) => () => void;
  readonly warn?: (ownerWindow: Window | undefined, message: string) => void;
}

const DOCUMENT_RUNTIME_TIMEOUT_MS = 30_000;
const WORKER_FALLBACK_WARNING =
  "Inkbook: Document Worker unavailable or failed; using the bounded main-thread fallback. Performance may be reduced.";

export function createWorkspaceSessionFactory(options: {
  readonly vault: Vault;
  readonly fileManager: FileManager;
  readonly profiles: WorkspaceRefreshProfiles;
  readonly owningWindow: WorkspaceRuntimeWindowPorts["owningWindow"];
  readonly fallbackWindow: WorkspaceRuntimeWindowPorts["fallbackWindow"];
  readonly hooks: VaultDocumentSessionHooks;
}): VaultDocumentSessionFactory {
  return new VaultDocumentSessionFactory(
    options.vault,
    options.fileManager,
    createWorkspaceDocumentRuntimes({
      owningWindow: options.owningWindow,
      fallbackWindow: options.fallbackWindow,
      workScheduler: (window) => options.profiles.workScheduler(window),
      ownerWindowVersion: () => options.profiles.ownerWindowVersion(),
      subscribeSchedulingProfile: (listener) => options.profiles.subscribe(listener),
    }),
    {
      ...options.hooks,
      prepareTextInkBounds: (documentId, snapshot, cancelled, elements) => {
        const ownerWindow = options.owningWindow(documentId);
        return prepareNativeTextInkBounds({
          cancelled,
          document: ownerWindow.document,
          elements,
          resources: snapshot.fontResources ?? [],
          scheduler: options.profiles.workScheduler(ownerWindow),
        });
      },
    },
  );
}

export function createWorkspaceDocumentRuntimes(
  windows: WorkspaceRuntimeWindowPorts,
): DocumentRuntimeFactories {
  const warnFallback = createFallbackWarning(windows);
  const workScheduler = (documentId: string): WorkScheduler => {
    let scheduler: WeakRef<WorkScheduler> | undefined;
    let ownerVersion: number | undefined;
    const refreshOwner = (): WorkScheduler => {
      const bound = windows.workScheduler(windows.owningWindow(documentId));
      // The workspace owns live schedulers; an idle document must not retain a closed realm.
      scheduler = new WeakRef(bound);
      ownerVersion = windows.ownerWindowVersion();
      return bound;
    };
    return createDocumentScheduler(() => {
      const bound = scheduler?.deref();
      return bound === undefined || ownerVersion !== windows.ownerWindowVersion()
        ? refreshOwner()
        : bound;
    }, refreshOwner);
  };
  return {
    workScheduler,
    clock: (documentId) => ({
      clearTimeout: (handle) => {
        if (isWindowTimeoutHandle(handle)) {
          clearWindowTimeout(handle);
        }
      },
      setTimeout: (callback, milliseconds) => {
        const ownerWindow = windows.owningWindow(documentId);
        return {
          handle: ownerWindow.setTimeout(callback, milliseconds),
          ownerWindow: new WeakRef(ownerWindow),
        } satisfies WindowTimeoutHandle;
      },
    }),
    create: (sessionId, workerEpoch, documentId) =>
      createWorkspaceWorker(
        windows,
        { sessionId, workerEpoch, documentId },
        workScheduler(documentId),
      ),
    createFallback: (sessionId, workerEpoch, isInputActive, documentId) => {
      warnFallback();
      return new DocumentWorkerRuntime(
        { sessionId, workerEpoch },
        new GestureAwareSliceScheduler({
          isInputActive,
          workScheduler: workScheduler(documentId),
        }),
      );
    },
    createStoreScheduler: (documentId, isCancelled, priority = "background") => {
      const scheduler = workScheduler(documentId);
      return {
        isCancelled,
        shouldYield: () => scheduler.shouldYield(),
        yieldControl: () => scheduler.checkpoint(undefined, priority) ?? Promise.resolve(),
      };
    },
    now: (documentId) => {
      const { performance } = windows.owningWindow(documentId);
      return Math.floor(performance.timeOrigin + performance.now());
    },
  };
}

async function createWorkspaceWorker(
  windows: WorkspaceRuntimeWindowPorts,
  identity: {
    readonly sessionId: string;
    readonly workerEpoch: number;
    readonly documentId: string;
  },
  scheduler: WorkScheduler,
): Promise<import("../../../persistence/worker/runtime/types").DocumentRuntimePort> {
  const { sessionId, workerEpoch, documentId } = identity;
  try {
    const ownerWindow = windows.owningWindow(documentId);
    return await createDocumentRuntime(sessionId, workerEpoch, ownerWindow, {
      workScheduler: scheduler,
      frameIntervalMilliseconds: () => scheduler.budgetMs() / FRAME_WORK_SHARE,
      requestTimeoutMilliseconds: DOCUMENT_RUNTIME_TIMEOUT_MS,
      subscribeSchedulingProfile: windows.subscribeSchedulingProfile,
      // The plugin realm outlives presentation transfers and closed pop-out windows.
      requestTimeoutNow: () => performance.now(),
      onExecutorFailure: (failure) =>
        warnWorkerFailure(windows, {
          sessionId,
          workerEpoch,
          kind: failure.kind,
          phase: failure.phase,
          ...(failure.errorName === undefined ? {} : { errorName: failure.errorName }),
          ...(failure.request === undefined ? {} : { request: failure.request }),
        }),
    });
  } catch (error) {
    warnWorkerFailure(windows, {
      sessionId,
      workerEpoch,
      kind: "error",
      phase: "construction",
      errorName: workerErrorName(error),
    });
    throw error;
  }
}

function warnWorkerFailure(
  windows: WorkspaceRuntimeWindowPorts,
  failure: Omit<WorkerRuntimeFailure, "errorName"> & {
    readonly sessionId: string;
    readonly workerEpoch: number;
    readonly errorName?: string;
  },
): void {
  try {
    const ownerWindow = windows.fallbackWindow();
    const message = `Inkbook: Document Worker failure; session=${failure.sessionId}; epoch=${failure.workerEpoch}; phase=${failure.phase}; kind=${failure.kind}; request=${failure.request?.type ?? "none"}; error=${failure.errorName ?? "unknown"}.`;
    if (windows.warn !== undefined) {
      windows.warn(ownerWindow, message);
    } else {
      ownerWindow?.document?.defaultView?.console?.warn(message);
    }
  } catch {
    // Console failures must not change executor recovery.
  }
}

/** Only fixed platform error names cross the console boundary. */
function workerErrorName(error: unknown): string {
  if (!(error instanceof Error || error instanceof DOMException)) {
    return "unknown";
  }
  switch (error.name) {
    case "AbortError":
    case "DataCloneError":
    case "Error":
    case "InvalidStateError":
    case "NotSupportedError":
    case "RangeError":
    case "SecurityError":
    case "SyntaxError":
    case "TypeError":
      return error.name;
    default:
      return "unknown";
  }
}

/** A document may move between windows while retaining its worker and dirty model. */
function createDocumentScheduler(
  current: () => WorkScheduler,
  refreshOwner: () => WorkScheduler,
): WorkScheduler {
  const forwarding = createWindowSchedulerForwarding(current);
  const lifetime = new AbortController();
  const waitForOwner = (
    original: WorkScheduler,
    pending: Promise<void>,
    signal: FrameCancellation | undefined,
    priority: WorkPriority | undefined,
    resume: (scheduler: WorkScheduler) => Promise<void> | undefined,
  ): Promise<void> => {
    const continueWith = (
      replacement: WorkScheduler,
      run: typeof resume,
    ): Promise<void> | undefined => {
      const next = run(replacement);
      return next === undefined
        ? undefined
        : waitForOwner(replacement, next, signal, priority, run);
    };
    return pending.then(
      () => {
        lifetime.signal.throwIfAborted();
        const replacement = refreshOwner();
        return replacement === original
          ? undefined
          : continueWith(replacement, (scheduler) => scheduler.checkpoint(signal, priority));
      },
      (error: unknown) => {
        if (
          !(error instanceof SchedulerDisposedError) ||
          lifetime.signal.aborted ||
          signal?.aborted
        ) {
          throw error;
        }
        const replacement = refreshOwner();
        if (replacement === original) {
          throw error;
        }
        return continueWith(replacement, resume);
      },
    );
  };
  function activeOwner(signal: FrameCancellation | undefined, priority: WorkPriority | undefined) {
    if (lifetime.signal.aborted) {
      return undefined;
    }
    const cancellation = documentWaitCancellation(lifetime.signal, signal);
    return {
      cancellation,
      original: current(),
      checkpoint: (scheduler: WorkScheduler) => scheduler.checkpoint(cancellation, priority),
      nextFrame: (scheduler: WorkScheduler) => scheduler.nextFrame(cancellation, priority),
    };
  }
  return {
    ...forwarding,
    checkpoint: (signal, priority) => {
      const owner = activeOwner(signal, priority);
      if (!owner) {
        return Promise.reject(new SchedulerDisposedError());
      }
      const { original, cancellation, checkpoint: resume } = owner;
      const pending = resume(original);
      return pending === undefined
        ? undefined
        : waitForOwner(original, pending, cancellation, priority, resume);
    },
    nextFrame: (signal, priority) => {
      const owner = activeOwner(signal, priority);
      if (!owner) {
        return Promise.reject(new SchedulerDisposedError());
      }
      const { original, cancellation, nextFrame: resume } = owner;
      return waitForOwner(original, resume(original), cancellation, priority, resume);
    },
    dispose: () => {
      lifetime.abort(new SchedulerDisposedError());
      forwarding.dispose();
    },
  };
}

function documentWaitCancellation(
  lifetime: FrameCancellation,
  caller?: FrameCancellation,
): FrameCancellation {
  if (caller === undefined) {
    return lifetime;
  }
  return {
    get aborted() {
      return lifetime.aborted || caller.aborted;
    },
    get reason() {
      return caller.aborted ? caller.reason : lifetime.reason;
    },
    addEventListener: (type, callback, options) => {
      lifetime.addEventListener(type, callback, options);
      caller.addEventListener(type, callback, options);
    },
    removeEventListener: (type, callback) => {
      lifetime.removeEventListener(type, callback);
      caller.removeEventListener(type, callback);
    },
  };
}

function createFallbackWarning(windows: WorkspaceRuntimeWindowPorts): () => void {
  const warnedWindows = new WeakSet<Window>();
  let warnedWithoutWindow = false;
  return () => {
    const ownerWindow = windows.fallbackWindow();
    if (ownerWindow === undefined) {
      if (warnedWithoutWindow) {
        return;
      }
      warnedWithoutWindow = true;
    } else {
      if (warnedWindows.has(ownerWindow)) {
        return;
      }
      warnedWindows.add(ownerWindow);
    }
    if (windows.warn !== undefined) {
      windows.warn(ownerWindow, WORKER_FALLBACK_WARNING);
      return;
    }
    if (ownerWindow !== undefined) {
      const ownerConsole = (ownerWindow as Window & { readonly console?: Pick<Console, "warn"> })
        .console;
      ownerConsole?.warn(WORKER_FALLBACK_WARNING);
    }
  };
}

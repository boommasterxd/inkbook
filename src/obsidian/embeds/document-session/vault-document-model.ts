import type {
  AutosaveSessionBaseOptions,
  ConfirmedPersistence,
} from "../../../persistence/saving/autosave/types";
import type { DocumentRuntimeFactories, EditableDocumentModel } from "./document-model-port";
import type {
  ElementReplacementHistoryData,
  ElementStore,
  PreparedElementReplacement,
  PreparedElementReplacementResult,
  StoreDelta,
  StoreSliceScheduler,
} from "../../../domain/store/public";
import {
  type FontResourceV2,
  type ImageResourceV3,
  type InkElementV1,
  type InkSnapshotV1,
  MAX_DERIVED_HEIGHT,
  validateInkPageV1,
} from "../../../domain/schema/public";
import type { AutosaveCoordinator } from "../../../persistence/saving/autosave/public";
import type { DocumentRuntimePort } from "../../../persistence/worker/runtime/public";
import type { ExistingFilePort } from "../../../persistence/saving/save-ports";
import type { InteractiveWorkPriority } from "../../../editor/session/interactive-work-priority";
import { RENDER_BANDS } from "../../../domain/commands/render-bands";
import { SessionClipboardCoordinator } from "./session-clipboard";
import type { SessionIdentity } from "../../../editor/session/session-port";
import { SessionScenePaths } from "./session-scene-paths";
import type { VaultDocumentSessionHooks } from "./vault-document-recovery";
import { attachEditableDocumentState } from "./editable-document-state";
import { createAutosaveSession } from "../../../persistence/saving/autosave/session-coordinator";
import { derivePageExtent } from "../../../domain/geometry/public";
import { prepareVaultStoreDelta } from "./vault-document-model-delta";
import { preparedPressurePathHint } from "../../../persistence/serialization/output/prepared-pressure-hints";

type EditableActions = Parameters<typeof attachEditableDocumentState>[0];
type EditableState = Parameters<typeof attachEditableDocumentState>[1];

export function isVaultPersistencePending(autosave: AutosaveCoordinator | undefined): boolean {
  return (
    autosave !== undefined &&
    (autosave.status === "debouncing" ||
      autosave.status === "saving" ||
      autosave.status === "waiting-for-gesture")
  );
}

export function createVaultEditableModel(options: {
  readonly actions: Omit<EditableActions, "store">;
  readonly state: EditableState;
  readonly store: ElementStore;
}): EditableDocumentModel {
  return attachEditableDocumentState({ store: options.store, ...options.actions }, options.state);
}

export function createVaultAutosaveSession(
  options: AutosaveSessionBaseOptions & {
    readonly files: ExistingFilePort;
    readonly identity: SessionIdentity;
    readonly page: () => InkSnapshotV1["page"];
    readonly store: ElementStore;
    readonly fontResources?: () => readonly FontResourceV2[];
    readonly imageResources?: () => readonly ImageResourceV3[];
    readonly formatVersion?: () => InkSnapshotV1["version"];
  },
): AutosaveCoordinator {
  const snapshotHeader = () => ({
    page: options.page(),
    revision: options.currentRevision(),
    version: options.formatVersion?.() ?? 1,
    ...(options.imageResources === undefined
      ? {}
      : { imageResources: [...options.imageResources()] }),
    ...(options.fontResources === undefined ? {} : { fontResources: [...options.fontResources()] }),
  });
  return createAutosaveSession({
    workScheduler: options.workScheduler,
    ...(options.beforeExistingWrite === undefined
      ? {}
      : { beforeExistingWrite: options.beforeExistingWrite }),
    ...(options.waitForBackground === undefined
      ? {}
      : { waitForBackground: options.waitForBackground }),
    clock: options.clock,
    confirmed: options.confirmed,
    ...(options.statusChanged ? { statusChanged: options.statusChanged } : {}),
    ...(options.createFallback === undefined ? {} : { createFallback: options.createFallback }),
    ...(options.createReplacement ? { createReplacement: options.createReplacement } : {}),
    currentRevision: options.currentRevision,
    executor: options.executor,
    initialRevision: options.initialRevision,
    isGestureActive: options.isGestureActive,
    orderByBand: (band) => ({ [band]: options.store.materializeBandOrder(band) }),
    outputHash: options.outputHash,
    path: options.identity.documentId,
    ...(options.requiresCanonicalRewrite === undefined
      ? {}
      : { requiresCanonicalRewrite: options.requiresCanonicalRewrite }),
    sessionId: options.identity.sessionId,
    ownsIntegrityElement: (element) => options.store.get(element.id)?.element === element,
    preparedPressurePaths: function* (revision, changedIds) {
      if (revision === options.currentRevision()) {
        for (const { record, parts } of options.store.preparedPressurePaths(changedIds)) {
          const hint = preparedPressurePathHint(record, parts, revision);
          if (hint !== undefined) {
            yield hint;
          }
        }
      }
    },
    integritySnapshot: () => ({
      format: "inkbook",
      ...snapshotHeader(),
      elements: RENDER_BANDS.flatMap((band) =>
        options.store.materializeBandOrder(band).map((id) => options.store.get(id)!.element),
      ),
    }),
    snapshot: () => options.store.materializeSnapshot(snapshotHeader()),
    vault: options.files,
    workerEpoch: options.workerEpoch,
  });
}

export function createVaultClipboardCoordinator(options: {
  readonly ensureFontResources?: (resources: readonly FontResourceV2[]) => void | Promise<void>;
  readonly autosave: () => AutosaveCoordinator | undefined;
  readonly disposed: () => boolean;
  readonly executor: () => DocumentRuntimePort | undefined;
  readonly now: () => number;
  readonly revision: () => number;
  readonly sessionId: string;
  readonly workerEpoch: () => number;
}): SessionClipboardCoordinator {
  return new SessionClipboardCoordinator({
    ...(options.ensureFontResources === undefined
      ? {}
      : { ensureFontResources: options.ensureFontResources }),
    disposed: options.disposed,
    executor: options.executor,
    recoverExecutorFailure: () => options.autosave()?.recoverWorkerExecutor() ?? false,
    synchronizeWorkerBaseline: async (identity) => {
      const autosave = options.autosave();
      return autosave !== undefined && autosave.synchronizeWorkerBaseline(identity);
    },
    now: options.now,
    revision: options.revision,
    sessionId: options.sessionId,
    workerEpoch: options.workerEpoch,
  });
}

export function createVaultSessionScenePaths(
  options: Omit<Parameters<typeof createVaultClipboardCoordinator>[0], "now">,
): SessionScenePaths {
  return new SessionScenePaths({
    ...options,
    canSynchronize: () => options.autosave()?.canSynchronizeWorkerBaseline() ?? false,
    recoverExecutorFailure: () => options.autosave()?.recoverWorkerExecutor() ?? false,
    synchronize: (identity) =>
      options.autosave()?.synchronizeWorkerBaseline(identity) ?? Promise.resolve(false),
  });
}

export function createVaultInputActivityActions(
  priority: InteractiveWorkPriority,
  executor: () => DocumentRuntimePort | undefined,
): Pick<EditableActions, "setGestureActive" | "setNavigationActive"> {
  const update = (active: boolean, source: "gesture" | "navigation"): void => {
    if (!priority.setInputActive(active, source)) {
      return;
    }
    if (source === "navigation") {
      executor()?.setNavigationActive?.(active);
    } else {
      executor()?.setLiveInputActive?.(active);
    }
  };
  return {
    setGestureActive: (active) => update(active, "gesture"),
    setNavigationActive: (active) => update(active, "navigation"),
  };
}

export function createConfirmedPersistenceObserver(options: {
  readonly active: () => boolean;
  readonly documentId: string;
  readonly lockedAspectRatio: () => number;
  readonly hooks: VaultDocumentSessionHooks;
}): (persistence: ConfirmedPersistence) => boolean {
  return ({ outputHash, revision, readBack }) => {
    const head = { documentId: options.documentId, outputHash, revision };
    const result = options.hooks.trustedHeads?.recordConfirmed(head);
    if (result?.status === "storage-error" || result?.status === "external-version") {
      return false;
    }
    if (!options.active()) {
      return true;
    }
    options.hooks.persisted?.({
      ...head,
      lockedAspectRatio: options.lockedAspectRatio(),
      ...(readBack === undefined ? {} : { readBack }),
    });
    return true;
  };
}

export function prepareVaultElementMutation(options: {
  readonly active: boolean;
  readonly cancellation: Parameters<EditableDocumentModel["prepareElementMutation"]>[1];
  readonly mutation: Parameters<EditableDocumentModel["prepareElementMutation"]>[0];
  readonly scheduler: (isCancelled: () => boolean) => StoreSliceScheduler;
  readonly store: ElementStore;
}): ReturnType<EditableDocumentModel["prepareElementMutation"]> {
  if (!options.active) {
    return Promise.resolve({ status: "cancelled", token: null });
  }
  if (
    options.cancellation.replaySource === "retained" &&
    options.cancellation.replay !== undefined
  ) {
    return options.store.prepareHistoryReplay(
      options.mutation,
      { ...options.scheduler(() => options.cancellation.isCancelled()), protectLocked: false },
      options.cancellation.replay,
    );
  }
  return options.store.prepareElementMutation(
    options.mutation,
    {
      ...options.scheduler(() => options.cancellation.isCancelled()),
      protectLocked: options.cancellation.protectLocked ?? true,
    },
    options.cancellation.replay,
  );
}

export async function prepareVaultElementRemoval(options: {
  readonly active: boolean;
  readonly cancellation: Parameters<EditableDocumentModel["prepareElementRemoval"]>[1];
  readonly ids: Parameters<EditableDocumentModel["prepareElementRemoval"]>[0];
  readonly scheduler: (isCancelled: () => boolean) => StoreSliceScheduler;
  readonly store: ElementStore;
}): ReturnType<EditableDocumentModel["prepareElementRemoval"]> {
  if (!options.active) {
    return { status: "cancelled", token: null };
  }
  const scheduler = options.scheduler(() => options.cancellation.isCancelled());
  return options.store.prepareElementRemoval(options.ids, {
    ...scheduler,
    protectLocked: options.cancellation.protectLocked ?? true,
  });
}

export function createVaultElementPreparationActions(options: {
  readonly active: () => boolean;
  readonly replacementActive: () => boolean;
  readonly replacementStore: () => ElementStore | undefined;
  readonly run: InteractiveWorkPriority["run"];
  readonly scheduler: (isCancelled: () => boolean, priority?: "frame") => StoreSliceScheduler;
  readonly store: ElementStore;
}): Pick<
  EditableActions,
  | "prepareElementMutation"
  | "prepareElementRemoval"
  | "prepareElementReplacement"
  | "prepareElementArrangement"
  | "prepareElementAppend"
> {
  return {
    prepareElementArrangement: (action, selection, cancellation) =>
      options.run(() =>
        !options.active()
          ? Promise.resolve({ status: "cancelled", token: null })
          : options.store.prepareElementArrangement(action, selection, {
              ...options.scheduler(() => cancellation.isCancelled(), "frame"),
              protectLocked: cancellation.protectLocked ?? true,
            }),
      ),
    prepareElementAppend: (elements, cancellation) =>
      options.run(() =>
        !options.active()
          ? Promise.resolve({ status: "cancelled", token: null })
          : options.store.prepareElementAppend(elements, {
              ...options.scheduler(() => cancellation.isCancelled(), "frame"),
              protectLocked: cancellation.protectLocked ?? true,
            }),
      ),
    prepareElementMutation: (mutation, cancellation) =>
      options.run(() =>
        prepareVaultElementMutation({
          active: options.active(),
          cancellation,
          mutation,
          scheduler: (isCancelled) => options.scheduler(isCancelled, "frame"),
          store: options.store,
        }),
      ),
    prepareElementRemoval: (ids, cancellation) =>
      options.run(() =>
        prepareVaultElementRemoval({
          active: options.active(),
          cancellation,
          ids,
          scheduler: (isCancelled) => options.scheduler(isCancelled, "frame"),
          store: options.store,
        }),
      ),
    prepareElementReplacement: (replacements, cancellation) =>
      options.run(() =>
        prepareVaultElementReplacement({
          active: options.replacementActive(),
          cancellation,
          replacements,
          scheduler: (isCancelled) => options.scheduler(isCancelled, "frame"),
          store: options.replacementStore(),
        }),
      ),
  };
}

export function prepareVaultElementReplacement(options: {
  readonly active: boolean;
  readonly cancellation: Parameters<EditableDocumentModel["prepareElementReplacement"]>[1];
  readonly replacements: readonly InkElementV1[];
  readonly scheduler: (isCancelled: () => boolean) => StoreSliceScheduler;
  readonly store: ElementStore | undefined;
}): Promise<PreparedElementReplacementResult> {
  if (options.store === undefined || !options.active) {
    return Promise.resolve({ status: "cancelled", token: null });
  }
  return options.store.prepareElementReplacement(options.replacements, {
    ...options.scheduler(() => options.cancellation.isCancelled()),
    protectLocked: options.cancellation.protectLocked ?? true,
  });
}

export function commitVaultElementReplacement(options: {
  readonly active: boolean;
  readonly capture?: (history: ElementReplacementHistoryData) => void;
  readonly recordDelta: (delta: StoreDelta) => void;
  readonly store: ElementStore | undefined;
  readonly token: PreparedElementReplacement;
}): "cancelled" | "committed" | "noop" {
  if (options.store === undefined || !options.active) {
    return "cancelled";
  }
  const result = options.store.commitPreparedElementReplacement(options.token);
  if (result.delta !== null) {
    options.recordDelta(result.delta);
    if (result.history !== null) {
      options.capture?.(result.history);
    }
  }
  return result.status;
}

export function recordVaultStoreDelta(options: {
  readonly imageResources?: readonly ImageResourceV3[];
  readonly autosave: AutosaveCoordinator | undefined;
  readonly delta: StoreDelta;
  readonly revision: number;
}): void {
  if (options.autosave === undefined) {
    return;
  }
  options.autosave.recordCommit({
    ...prepareVaultStoreDelta(options.delta),
    ...(options.imageResources === undefined ? {} : { imageResources: options.imageResources }),
    dirtyBands: Object.entries(options.delta.dirtyBands).flatMap(([band, dirty]) =>
      dirty && (band === "image" || band === "highlight" || band === "content") ? [band] : [],
    ),
    modelRevision: options.revision,
  });
}

export function commitVaultPage(options: {
  readonly autosave: AutosaveCoordinator | undefined;
  readonly commit: (state: {
    readonly page: InkSnapshotV1["page"];
    readonly revision: number;
  }) => void;
  readonly page: InkSnapshotV1["page"];
  readonly revision: number;
  readonly store: ElementStore | undefined;
}): void {
  if (options.store === undefined || options.autosave === undefined) {
    return;
  }
  const revision = options.revision + 1;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new RangeError("Invalid revision.");
  }
  const validation = validateInkPageV1(options.page);
  if (!validation.ok) {
    throw new RangeError(
      `Page update is invalid (${validation.error.code} at ${validation.error.path}).`,
    );
  }
  validatePageExtent(options.store, validation.value);
  const page = { ...validation.value, background: { ...validation.value.background } };
  options.commit({ page, revision });
  options.autosave.recordCommit({ modelRevision: revision, page });
}

export function requireVaultPage(page: InkSnapshotV1["page"] | undefined): InkSnapshotV1["page"] {
  if (page === undefined) {
    throw new Error("The document page is unavailable.");
  }
  return page;
}

function validatePageExtent(store: ElementStore, page: InkSnapshotV1["page"]): void {
  const indexedBottom = store.size === 0 ? null : store.getMaximumBottom();
  if (indexedBottom !== undefined && pageExtentFits(page, indexedBottom)) {
    return;
  }

  // The index can retain an overestimate after its bounded cleanup of stale entries.
  let bottom: number | null = null;
  const order = store.beginOrder();
  for (let step = order.advance(); step.id !== undefined; step = order.advance()) {
    const { maxY } = store.get(step.id)!.bounds;
    bottom = bottom === null ? maxY : Math.max(bottom, maxY);
  }
  if (!pageExtentFits(page, bottom)) {
    throw new RangeError("Page update exceeds the maximum derived height.");
  }
}

function pageExtentFits(page: InkSnapshotV1["page"], bottom: number | null): boolean {
  const extent = derivePageExtent(page, bottom);
  return extent.activeHeight <= MAX_DERIVED_HEIGHT && extent.lockedHeight <= MAX_DERIVED_HEIGHT;
}

export function createVaultStoreScheduler(
  runtimes: DocumentRuntimeFactories,
  documentId: string,
  unavailable: () => boolean,
): (cancelled: () => boolean, priority?: "frame") => StoreSliceScheduler {
  return (cancelled, priority) =>
    runtimes.createStoreScheduler(documentId, () => unavailable() || cancelled(), priority);
}

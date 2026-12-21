import {
  type MountedSceneElement,
  createMountedElement,
  retainTextScaleFeedback,
  updatePreviewTransform,
} from "../content/mounted-element";
import type { MutableSceneInstrumentation, SceneElementRecord, SceneStorePort } from "../types";
import type { Bounds } from "../../../domain/geometry/primitives";
import type { DetachedSceneElementCache } from "../content/detached-element-cache";
import { MountSlice } from "./mount-slice";
import type { PreparedPressureGeometryPort } from "../../../domain/geometry/pressure/prepared-pressure-geometry";
import type { ProgressivePreviewPath } from "../content/progressive-preview-path";
import { RemoteScenePaths } from "../content/remote-scene-paths";
import type { SceneImageResources } from "../content/image-resources";
import type { ScenePathCache } from "../content/path-cache";
import { SceneTextPreparation } from "../content/scene-text-preparation";
import type { SvgPathPart } from "../../../domain/geometry/svg-path-part";
import type { TextElementV2 } from "../../../domain/schema/public";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { localPressureGeometry } from "../content/stroke-position";

export interface PreviewTransform {
  readonly textBasis?: TextElementV2 | undefined;
  readonly matrix?: readonly [number, number, number, number, number, number] | undefined;
  readonly strokeWidthScale: number | null;
  readonly transform: string | null;
  readonly version: number;
}

interface PendingPath {
  readonly id: string;
  readonly version: number;
  readonly path: ProgressivePreviewPath;
}

interface MountPreparationOptions {
  readonly imageResources?: SceneImageResources;
  readonly textViewport?: (element: TextElementV2) => Bounds | undefined;
  readonly mounted?: ReadonlyMap<string, MountedSceneElement>;
  readonly ownerDocument: Document;
  readonly instrumentation: MutableSceneInstrumentation;
  readonly pathCache: ScenePathCache;
  readonly store: SceneStorePort;
  readonly upcomingIds?: () => Iterable<string>;
  readonly onPathsReady?: () => void;
  readonly detachedCache?: DetachedSceneElementCache;
  readonly scheduler?: WorkScheduler;
  readonly isViewport?: (record: SceneElementRecord) => boolean;
  readonly takePreparedPath?: (record: SceneElementRecord) => readonly SvgPathPart[] | undefined;
}

/** Owns one cancellable cold stroke build, never a queue of retained documents. */
export class SceneMountPreparation {
  #pending: PendingPath | undefined;
  #cached: MountedSceneElement | undefined;
  readonly #remote: RemoteScenePaths;
  readonly #text: SceneTextPreparation;

  public constructor(private readonly options: MountPreparationOptions) {
    this.#text = new SceneTextPreparation(options);
    this.#remote = new RemoteScenePaths(options.store, {
      ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }),
      ...(options.isViewport === undefined ? {} : { isViewport: options.isViewport }),
      ...(options.onPathsReady === undefined ? {} : { onReady: options.onPathsReady }),
      isCached: (record) =>
        options.pathCache.has(record.id, record.geometryVersion) ||
        options.pathCache.read(
          record.element,
          options.store.pressureGeometry?.(record.id, record.geometryVersion),
          record.geometryVersion,
        ) !== undefined,
      onPrepared: (record, parts) => {
        const pressure = options.store.pressureGeometry?.(record.id, record.geometryVersion);
        localPressureGeometry(record.element, pressure)?.publishPath?.(parts);
        options.pathCache.completePreparation(record.element, parts, record.geometryVersion);
      },
      ownsPrepared: (record, parts) => options.pathCache.ownsPrepared(record.element, parts),
    });
  }

  public isCurrent(entry: MountedSceneElement): boolean {
    const record = this.options.store.get(entry.id);
    return (
      record?.geometryVersion === entry.geometryVersion &&
      record.paintVersion === entry.paintVersion &&
      record.band === entry.band
    );
  }

  public get pendingId(): string | undefined {
    return this.#pending?.id ?? this.#cached?.id;
  }

  public get waiting(): boolean {
    return this.#pending === undefined && this.#cached === undefined && this.#remote.waiting;
  }

  public get waitingForPreparation(): boolean {
    return this.#pending !== undefined || this.#cached !== undefined || this.#remote.waiting;
  }

  public memoryUsage(): number {
    return (
      (this.#pending?.path.memoryUsage() ?? 0) +
      this.#remote.memoryUsage() +
      this.#text.memoryUsage() +
      (this.#cached?.text?.memoryUsage() ?? 0)
    );
  }

  public cancel(retainVisible?: (id: string) => boolean): void {
    this.cancelCached();
    this.#text.cancel();
    this.#remote.cancel(retainVisible);
    const pending = this.#pending;
    if (
      pending !== undefined &&
      retainVisible?.(pending.id) === true &&
      this.options.store.get(pending.id)?.geometryVersion === pending.version
    ) {
      return;
    }
    this.cancelLocal();
  }

  private cancelLocal(): void {
    this.#pending?.path.cancel();
    this.#pending = undefined;
  }

  private cancelCached(): void {
    const cached = this.#cached;
    this.#cached = undefined;
    cached?.text?.cancelPreparation();
    if (cached) {
      this.options.detachedCache?.retain(cached);
    }
  }

  public pauseLocal(id: string): void {
    if (this.#pending?.id === id) {
      this.cancelLocal();
    }
  }

  public release(id: string, deferRetarget = false): void {
    if (this.#cached?.id === id) {
      this.cancelCached();
    }
    this.#text.cancel(id);
    this.#remote.invalidate(id, deferRetarget);
    if (this.#pending?.id === id) {
      this.cancelLocal();
    }
  }

  public flushRetargets(): void {
    this.#remote.flushRetargets();
  }

  public finish(id: string, version?: number): void {
    if (this.#cached?.id === id) {
      this.cancelCached();
    }
    this.#text.cancel(id);
    this.#remote.release(id, this.options.upcomingIds, version);
    if (this.#pending?.id === id && (version === undefined || this.#pending.version === version)) {
      this.cancelLocal();
    }
  }

  public stage(
    record: SceneElementRecord,
    slice: MountSlice,
    preview: PreviewTransform | undefined,
    allowLocal = true,
  ): MountedSceneElement | undefined {
    if (
      this.#cached &&
      (this.#cached.id !== record.id ||
        this.#cached.geometryVersion !== record.geometryVersion ||
        this.#cached.paintVersion !== record.paintVersion)
    ) {
      this.cancelCached();
    }
    let entry =
      this.#cached ?? this.options.detachedCache?.take(record, this.options.instrumentation);
    if (entry === undefined) {
      const parts = this.prepare(record, slice, allowLocal);
      if (parts === undefined) {
        return undefined;
      }
      entry = createMountedElement(
        this.options.ownerDocument,
        record,
        parts,
        this.options.instrumentation,
        this.#text.take(record.id),
        this.options.imageResources,
      );
    }
    if (preview !== undefined) {
      retainTextScaleFeedback(entry, preview.textBasis, preview.matrix);
      updatePreviewTransform(
        entry,
        preview.transform,
        preview.version,
        preview.strokeWidthScale,
        this.options.instrumentation,
        preview.matrix,
      );
    } else if (entry.text !== undefined) {
      // Only a suspended text mount can still carry an earlier preview here.
      // Fresh paths and detached cache hits already have their base transform.
      retainTextScaleFeedback(entry);
      updatePreviewTransform(entry, null, 0, null, this.options.instrumentation);
    }
    if (entry.text) {
      this.#cached = entry;
      if (!slice.prepare({ step: (deadline, now) => entry.text!.prepareViewport(deadline, now) })) {
        return undefined;
      }
      this.#cached = undefined;
    }
    return entry;
  }

  public prepare(
    record: SceneElementRecord,
    slice: MountSlice,
    allowLocal = true,
    preemptLocal = false,
  ): readonly SvgPathPart[] | undefined {
    if (record.element.kind === "image") {
      return [];
    }
    if (record.element.kind === "text") {
      return this.prepareOther(record, slice, undefined);
    }
    const { store, pathCache } = this.options;
    const retained = pathCache.take(record.id, record.geometryVersion);
    const pressure =
      retained === undefined
        ? store.pressureGeometry?.(record.id, record.geometryVersion)
        : undefined;
    const cached = retained ?? this.cachedPath(record, pressure);
    if (cached !== undefined) {
      this.finish(record.id, record.geometryVersion);
      return cached;
    }
    if (record.element.kind !== "stroke") {
      return this.prepareOther(record, slice, pressure);
    }
    return this.prepareStroke(record, slice, allowLocal, preemptLocal, pressure);
  }

  private prepareStroke(
    record: SceneElementRecord,
    slice: MountSlice,
    allowLocal: boolean,
    preemptLocal: boolean,
    pressure: PreparedPressureGeometryPort | undefined,
  ): readonly SvgPathPart[] | undefined {
    const { pathCache } = this.options;
    if (preemptLocal && this.#pending?.id !== record.id) {
      this.cancelLocal();
    }
    if (this.#pending?.id !== record.id || this.#pending.version !== record.geometryVersion) {
      if (this.#pending !== undefined) {
        return undefined;
      }
      const remote = this.#remote.read(record, this.options.upcomingIds ?? (() => []));
      if (remote === "pending") {
        return undefined;
      }
      if (remote !== undefined) {
        return remote;
      }
      this.#pending = {
        id: record.id,
        version: record.geometryVersion,
        path: pathCache.startPreparation(record.element, pressure),
      };
    }
    if (!allowLocal || !slice.prepare(this.#pending.path)) {
      return undefined;
    }
    const parts = this.#pending.path.parts!;
    localPressureGeometry(record.element, pressure)?.publishPath?.(parts);
    pathCache.completePreparation(record.element, parts, record.geometryVersion);
    this.#pending = undefined;
    return parts;
  }

  private cachedPath(
    record: SceneElementRecord,
    pressure: PreparedPressureGeometryPort | undefined,
  ): readonly SvgPathPart[] | undefined {
    const { pathCache } = this.options;
    const cached = pathCache.read(record.element, pressure, record.geometryVersion);
    if (cached !== undefined) {
      return cached;
    }
    const prepared = this.options.takePreparedPath?.(record);
    if (prepared !== undefined) {
      localPressureGeometry(record.element, pressure)?.publishPath?.(prepared);
      pathCache.completePreparation(record.element, prepared, record.geometryVersion);
    }
    return prepared;
  }
  private prepareOther(
    record: SceneElementRecord,
    slice: MountSlice,
    pressure: PreparedPressureGeometryPort | undefined,
  ): readonly SvgPathPart[] | undefined {
    if (record.element.kind === "text") {
      return this.#text.prepare(record, slice) ? [] : undefined;
    }
    return this.options.pathCache.build(record.element, pressure);
  }
}

/** Admits already mounted canonical geometry through the shared scene path preparation. */
export function createMountedGeometryAdmission(
  preparation: () => SceneMountPreparation,
  canPrepare: (id: string) => boolean,
) {
  let waitingForGeometryAdmission = false;
  return {
    prepareGeometry: (
      record: SceneElementRecord,
      deadline: number,
      now: () => number,
      preemptLocal: boolean,
    ) => {
      if (!preemptLocal && !canPrepare(record.id)) {
        waitingForGeometryAdmission = true;
        preparation().pauseLocal(record.id);
        return undefined;
      }
      waitingForGeometryAdmission = false;
      return preparation().prepare(record, new MountSlice(deadline, now), true, preemptLocal);
    },
    waitingForPaths: () => waitingForGeometryAdmission || preparation().waiting,
    releaseGeometry: (id: string, version?: number) => preparation().finish(id, version),
  };
}

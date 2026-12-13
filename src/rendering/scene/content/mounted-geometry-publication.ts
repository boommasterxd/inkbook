import { type MountedSceneElement, updateMountedGeometry } from "./mounted-element";
import type { SceneElementRecord, SceneStorePort } from "../types";
import type { CommittedPreviewGeometry } from "../presentation/committed-preview-geometry";
import type { PreviewPublicationContext } from "./element-preview-publication";
import type { PreviewTransform } from "../reconciliation/scene-visibility-reconciler";
import type { ScenePathCache } from "./path-cache";
import type { ScenePublicationBudget } from "../reconciliation/mount-slice";
import type { SvgPathPart } from "../../../domain/geometry/element-path";
import { mountedGeometryPath } from "./mounted-geometry-path";

export interface GeometryPublicationPorts extends PreviewPublicationContext {
  readonly prepareGeometry: (
    record: SceneElementRecord,
    deadline: number,
    now: () => number,
    preemptLocal: boolean,
  ) => readonly SvgPathPart[] | undefined;
  readonly waitingForPaths: () => boolean;
  readonly releaseGeometry: (id: string, version?: number) => void;
  readonly mounted: ReadonlyMap<string, MountedSceneElement>;
  readonly store: SceneStorePort;
  readonly pathCache: ScenePathCache;
}

/** Publishes canonical geometry and maintains the current path-admission result. */
export class MountedGeometryPublication {
  public waitingForPaths = false;

  public constructor(
    private readonly ports: GeometryPublicationPorts,
    private readonly context: {
      readonly retained: CommittedPreviewGeometry;
      readonly selectionDirty: Set<string>;
      readonly unmounted: (id: string) => void;
      readonly finished: (
        record: SceneElementRecord,
        desired: PreviewTransform | undefined,
      ) => void;
    },
  ) {}

  public write(
    id: string,
    deadline: number,
    now: () => number,
    publication: ScenePublicationBudget,
  ): boolean {
    this.waitingForPaths = false;
    const entry = this.ports.mounted.get(id);
    const liveRecord = this.ports.store.get(id);
    const record = this.ports.selectionRuns.canonicalTarget(id) ?? liveRecord;
    if (entry === undefined || record === undefined) {
      this.ports.releaseGeometry(id);
      this.context.unmounted(id);
      return true;
    }
    const liveDesired = this.ports.selectionRuns.pendingPreview(id);
    if (entry.geometryVersion === record.geometryVersion) {
      if (!this.ports.selectionRuns.update(entry, record)) {
        return false;
      }
      this.ports.selectionTraces.transform(id, entry);
      this.context.finished(record, liveDesired);
      return true;
    }
    const currentVersion = liveRecord?.geometryVersion === record.geometryVersion;
    if (
      record.element.kind === "text" &&
      this.ports.prepareGeometry(record, deadline, now, true) === undefined
    ) {
      return false;
    }
    const pressure = currentVersion
      ? this.ports.store.pressureGeometry?.(record.id, record.geometryVersion)
      : undefined;
    const canonicalStroke = record.element.kind === "stroke" && currentVersion;
    const parts = mountedGeometryPath(entry, record, {
      currentVersion,
      pressure,
      deadline,
      now,
      retained: this.context.retained,
      runs: this.ports.selectionRuns,
      paths: this.ports.pathCache,
      prepare: this.ports.prepareGeometry,
    });
    if (parts === undefined) {
      this.waitingForPaths = canonicalStroke && this.ports.waitingForPaths();
      return false;
    }
    if (!this.update(entry, record, parts, publication)) {
      return false;
    }
    this.context.finished(record, liveDesired);
    return true;
  }
  public update(
    entry: MountedSceneElement,
    record: SceneElementRecord,
    parts: readonly SvgPathPart[],
    publication?: ScenePublicationBudget,
  ): boolean {
    const geometryChanged = entry.geometryVersion !== record.geometryVersion;
    if (geometryChanged && !this.ports.pathCache.has(record.id, record.geometryVersion)) {
      this.ports.pathCache.completePreparation(record.element, parts, record.geometryVersion);
    }
    updateMountedGeometry(
      entry,
      record,
      parts,
      this.ports.dom.ownerDocument,
      this.ports.dom.group(entry.band),
      this.ports.instrumentation,
    );
    if (entry.text !== undefined) {
      this.ports.onTextPublished?.(entry.id);
    }
    const ready = this.ports.selectionRuns.update(entry, record);
    if (this.ports.selectionTraces.update(entry, record.element, parts, publication)) {
      this.context.selectionDirty.delete(entry.id);
    } else {
      this.context.selectionDirty.add(entry.id);
    }
    return ready;
  }
}

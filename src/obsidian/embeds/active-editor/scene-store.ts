import { FILE_SCHEMA_LIMITS, type PointV1 } from "../../../domain/schema/public";
import { type RenderBand, renderBandOf } from "../../../domain/commands/render-bands";
import type { SceneStorePort, SpatialQuerySink } from "../../../rendering/scene/index";
import { elementContainsPoint, hasStrokeHitGeometry } from "../../../editor/selection/public";
import type { ActiveDocumentMemoryStorePort } from "../../../editor/session/active-document-memory-coordinator";
import type { Bounds } from "../../../domain/geometry/public";
import { ConnectionCycleCache } from "./connection-cycle-cache";
import type { ElementStore } from "../../../domain/store/public";
import type { SnapTarget } from "../../../editor/snapping/snap-candidate";
import { SpatialQueryScratch } from "../../../domain/spatial/index";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { isAnchorTarget } from "../../../domain/geometry/anchors";
import { mayHaveAnchorInBounds } from "../../../domain/geometry/anchor-query";

export class ElementSceneStore implements SceneStorePort, ActiveDocumentMemoryStorePort {
  readonly #scratch = new SpatialQueryScratch<string>();
  readonly #store: ElementStore;
  readonly #connections: ConnectionCycleCache;
  readonly #unsubscribeMemoryUsage: () => void;

  public constructor(store: ElementStore, onMemoryUsageChanged: () => void = () => undefined) {
    this.#store = store;
    this.#connections = new ConnectionCycleCache(store, onMemoryUsageChanged);
    this.#unsubscribeMemoryUsage = store.subscribeMemoryUsage(onMemoryUsageChanged);
  }
  public prepareScenePaths: SceneStorePort["prepareScenePaths"];

  public get(id: string): ReturnType<SceneStorePort["get"]> {
    const record = this.#store.get(id);
    const rank = this.#store.rankInBand(id);
    if (record === undefined || rank === undefined) {
      return undefined;
    }
    return {
      band: renderBandOf(record.element),
      bounds: record.bounds,
      element: record.element,
      geometryVersion: record.geometryVersion,
      id,
      paintVersion: record.paintVersion,
      rank,
      ...(record.textPaintGeometry === undefined
        ? {}
        : { textPaintGeometry: record.textPaintGeometry }),
    };
  }

  public pressureGeometry(id: string, geometryVersion: number) {
    return this.#store.pressureGeometry(id, geometryVersion);
  }

  public getGeometry(id: string) {
    return this.#store.get(id);
  }

  public rankInBand(id: string): number | undefined {
    return this.#store.rankInBand(id);
  }

  public beginQuery(bounds: Bounds): ReturnType<ElementStore["beginQuery"]> {
    return this.#store.beginQuery(bounds);
  }

  public readRevision(): number {
    return this.#store.mutationVersion;
  }

  public beginOrder(): ReturnType<ElementStore["beginOrder"]> {
    return this.#store.beginOrder();
  }

  public query(bounds: Bounds, sink: SpatialQuerySink): void {
    const count = this.#store.query(bounds, this.#scratch);
    for (let index = 0; index < count; index += 1) {
      sink.add(this.#scratch.at(index));
    }
  }

  public getSnapTarget(id: string, bounds?: Bounds): SnapTarget | null {
    if (bounds !== undefined) {
      const element = this.#store.get(id)?.element;
      if (
        element === undefined ||
        !isAnchorTarget(element) ||
        !mayHaveAnchorInBounds(element, bounds)
      ) {
        return null;
      }
    }
    const anchors = this.#store.getSemanticAnchors(id);
    const rank = this.#store.getRank(id);
    return anchors === null || rank === undefined
      ? null
      : {
          anchors,
          rank: rank.rank + (rank.band === "content" ? FILE_SCHEMA_LIMITS.elements : 0),
        };
  }

  public canConnect(sourceId: string, targetId: string): boolean {
    return this.#connections.canConnect(sourceId, targetId);
  }

  public prepareConnections(
    sourceId: string,
    scheduler: WorkScheduler,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.#connections.prepare(sourceId, scheduler, signal);
  }

  public clearConnections(): void {
    this.#connections.clear();
  }

  public memoryUsage(): ReturnType<ActiveDocumentMemoryStorePort["memoryUsage"]> {
    const usage = this.#store.activeDocumentMemoryUsage();
    return {
      ...usage,
      selectionGeometryCacheBytes:
        (usage.selectionGeometryCacheBytes ?? 0) + this.#connections.memoryUsage(),
      pressurePathCacheBytes: usage.pressurePathCacheBytes,
    };
  }

  public setActiveDocumentMemoryPressure(active: boolean): void {
    this.#store.setActiveDocumentMemoryPressure(active);
    this.#connections.setMemoryPressure(active);
  }

  public materializeBandOrder(band: "content" | "highlight"): readonly string[] {
    return this.#store.materializeBandOrder(band);
  }

  public bandSize(band: RenderBand): number {
    return this.#store.bandSize(band);
  }

  public hit(point: PointV1, pointerType: "mouse" | "pen" | "touch", zoom: number): string | null {
    if (!Number.isFinite(zoom) || zoom <= 0) {
      return null;
    }
    const radius = (pointerType === "touch" ? 14 : 8) / zoom;
    const count = this.#store.query(
      {
        minX: point.x - radius,
        minY: point.y - radius,
        maxX: point.x + radius,
        maxY: point.y + radius,
      },
      this.#scratch,
    );
    if (count === 0) {
      return null;
    }
    if (count === 1) {
      return this.#paintedHit(this.#scratch.at(0), point, radius);
    }

    // When every ID survived the spatial query, the Store already holds their
    // complete paint order. A partial query orders only its local candidates.
    const local = count === this.#store.size ? undefined : this.#candidateRanks(count);
    for (const band of ["content", "highlight", "image"] as const) {
      const ranks = local?.[band];
      const length = ranks?.length ?? this.#store.bandSize(band);
      for (let index = length - 1; index >= 0; index -= 1) {
        const id = this.#store.idAtRank(band, ranks?.[index] ?? index);
        if (id !== undefined && this.#paintedHit(id, point, radius) !== null) {
          return id;
        }
      }
    }
    return null;
  }

  #candidateRanks(count: number): Record<RenderBand, number[]> {
    const ranks: Record<RenderBand, number[]> = { content: [], highlight: [], image: [] };
    for (let index = 0; index < count; index += 1) {
      const rank = this.#store.getRank(this.#scratch.at(index));
      if (rank !== undefined) {
        ranks[rank.band].push(rank.rank);
      }
    }
    for (const band of Object.values(ranks)) {
      band.sort((left, right) => left - right);
    }
    return ranks;
  }

  #paintedHit(id: string, point: PointV1, radius: number): string | null {
    const record = this.#store.get(id);
    if (
      record === undefined ||
      (record.element.kind === "stroke" && !hasStrokeHitGeometry(record.element))
    ) {
      return null;
    }
    const hit = elementContainsPoint(
      record.element,
      point,
      radius,
      record.element.kind === "stroke"
        ? this.pressureGeometry(id, record.geometryVersion)
        : undefined,
      record.textPaintGeometry,
    );
    return hit ? id : null;
  }

  public release(): void {
    this.#connections.release();
    this.#unsubscribeMemoryUsage();
    this.#scratch.release();
  }
}

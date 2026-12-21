import type { SceneDeltaEntry, SceneStoreDelta, SceneStorePort } from "./types";
import type { Bounds } from "../../domain/geometry/public";
import type { DetachedSceneElementCache } from "./content/detached-element-cache";
import type { SceneContentRenderer } from "./content-renderer";
import type { ScenePathCache } from "./content/path-cache";
import type { SceneVisibilityState } from "./visibility/visibility-state";
import { calculateElementBounds } from "../../domain/geometry/public";

export interface SceneDeltaRoutingPorts {
  readonly content: SceneContentRenderer;
  readonly detachedCache?: DetachedSceneElementCache;
  readonly invalidateVisibility: (preserveMembershipReuse?: boolean) => void;
  readonly markOrderVisibilityDirty: () => void;
  readonly pathCache: ScenePathCache;
  readonly store: SceneStorePort;
  readonly visibility: SceneVisibilityState;
}

export function routeSceneDelta(delta: SceneStoreDelta, ports: SceneDeltaRoutingPorts): void {
  let visibilityChanges: SceneDeltaEntry[] | undefined;
  let orderIds: string[] | undefined;
  let onlyNewOrder = true;
  let membershipChanged = false;
  let onlyRemovals = !ports.content.hasVisibilityWork;
  let geometryOnly = delta.affected.length > 0;
  for (const affected of delta.affected) {
    geometryOnly &&= reusableGeometryChange(affected);
    const localMembership = completeMembershipChange(affected, ports.store);
    membershipChanged ||= localMembership;
    onlyRemovals &&= completeRemoval(affected, localMembership);
    prepareMembershipFade(affected, delta.historyReplay, ports.content);
    let geometryDirty = false;
    let visibilityDirty = false;
    for (const domain of affected.domains) {
      if (domain === "geometry") {
        ports.content.markGeometry(affected.id, affected);
        geometryDirty = true;
        visibilityDirty = true;
      } else if (domain === "paint") {
        ports.content.markPaint(affected.id);
      } else if (domain === "order") {
        if (localMembership) {
          continue;
        }
        orderIds ??= [];
        orderIds.push(affected.id);
        onlyNewOrder &&= affected.before === null && affected.after != null;
      } else if (domain === "visibility") {
        releaseRemovedElement(affected.id, geometryDirty, ports);
        visibilityDirty = true;
      }
    }
    if (!visibilityDirty) {
      continue;
    }
    visibilityChanges ??= [];
    visibilityChanges.push(affected);
  }
  routeOrderChanges(orderIds, onlyNewOrder, membershipChanged, ports);
  ports.content.finishGeometryDelta(geometryOnly);
  if (visibilityChanges !== undefined) {
    if (beginMembership(delta, onlyRemovals, ports)) {
      ports.invalidateVisibility(true);
    } else {
      invalidateVisibility(visibilityChanges, ports);
    }
  }
  invalidateDetachedElements(delta, ports);
}

function beginMembership(
  delta: SceneStoreDelta,
  onlyRemovals: boolean,
  ports: SceneDeltaRoutingPorts,
): boolean {
  const [change] = delta.affected;
  if (onlyRemovals) {
    return ports.visibility.beginMembership(delta.affected.length === 1 ? change?.id : undefined);
  }
  if (
    delta.affected.length !== 1 ||
    change?.before !== null ||
    change.after == null ||
    !change.domains.includes("visibility") ||
    ports.content.hasVisibilityWork
  ) {
    return false;
  }
  const record = ports.store.get(change.id);
  return (
    record?.element === change.after &&
    record.rank + 1 === ports.store.bandSize?.(record.band) &&
    ports.visibility.beginMembership(record)
  );
}

function routeOrderChanges(
  orderIds: string[] | undefined,
  onlyNewOrder: boolean,
  membershipChanged: boolean,
  ports: SceneDeltaRoutingPorts,
): void {
  // Membership shifts dense ranks while preserving retained SVG order.
  if (membershipChanged) {
    ports.detachedCache?.invalidateRanks();
  }
  if (orderIds === undefined) {
    return;
  }
  ports.content.markOrders(orderIds);
  if (orderIds.length !== 1 || !onlyNewOrder) {
    ports.markOrderVisibilityDirty();
  }
}

function completeRemoval(change: SceneDeltaEntry, membership: boolean): boolean {
  return (
    membership &&
    change.before != null &&
    change.after === null &&
    change.beforeBounds != null &&
    change.afterBounds === null
  );
}

function prepareMembershipFade(
  affected: SceneDeltaEntry,
  historyReplay: boolean | undefined,
  content: SceneContentRenderer,
): void {
  if (affected.before === null && affected.after != null && historyReplay !== true) {
    content.setElementFade([affected.id], null);
  }
  if (affected.after === null && !(historyReplay === true && affected.before != null)) {
    content.prepareElementRemoval(affected.id);
  }
}

function invalidateDetachedElements(delta: SceneStoreDelta, ports: SceneDeltaRoutingPorts): void {
  if (ports.detachedCache === undefined) {
    return;
  }
  for (const affected of delta.affected) {
    if (affected.domains.includes("geometry") || ports.store.get(affected.id) === undefined) {
      ports.detachedCache.invalidate(affected.id);
    }
  }
}

function invalidateVisibility(
  changes: readonly SceneDeltaEntry[],
  ports: SceneDeltaRoutingPorts,
): void {
  if (
    changes.length > 1 &&
    changes.some((change) => change.before === undefined || change.after === undefined)
  ) {
    ports.visibility.invalidateForChanges();
  } else {
    for (const affected of changes) {
      ports.visibility.invalidateForChanges(
        affected.beforeBounds ?? elementBounds(affected.before),
        affected.afterBounds ?? currentBounds(affected, ports.store),
        affected.before !== undefined && affected.after !== undefined ? affected.id : undefined,
      );
    }
  }
  ports.invalidateVisibility();
}

function completeMembershipChange(change: SceneDeltaEntry, store: SceneStorePort): boolean {
  if (!change.domains.includes("visibility")) {
    return false;
  }
  if (change.before != null && change.after === null) {
    return store.get(change.id) === undefined;
  }
  return (
    change.before === null && change.after != null && store.get(change.id)?.element === change.after
  );
}

function releaseRemovedElement(
  id: string,
  geometryDirty: boolean,
  ports: SceneDeltaRoutingPorts,
): void {
  if (ports.store.get(id) !== undefined) {
    return;
  }
  if (!geometryDirty) {
    ports.pathCache.invalidate(id);
  }
  ports.visibility.releaseId(id);
}

function currentBounds(
  affected: SceneDeltaEntry,
  store: SceneStorePort,
): Bounds | null | undefined {
  if (affected.after === undefined) {
    return undefined;
  }
  if (affected.after === null) {
    return null;
  }
  return store.get(affected.id)?.bounds ?? calculateElementBounds(affected.after);
}

function elementBounds(element: SceneDeltaEntry["before"]): Bounds | null | undefined {
  return element === undefined || element === null ? element : calculateElementBounds(element);
}

function reusableGeometryChange(change: SceneDeltaEntry): boolean {
  return (
    change.before != null &&
    change.after != null &&
    change.domains.every((domain) => domain === "geometry" || domain === "connection")
  );
}

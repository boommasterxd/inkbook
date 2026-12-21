import type { SceneGeometryRecord, SceneStorePort } from "./types";

/** A missing record from a specialized lookup is authoritative, too. */
export function readSceneGeometry(
  store: SceneStorePort,
  id: string,
): SceneGeometryRecord | undefined {
  return store.getGeometry === undefined ? store.get(id) : store.getGeometry(id);
}

/** A mounted root only needs the current paint rank, not a new presentation record. */
export function readSceneRank(store: SceneStorePort | undefined, id: string): number | undefined {
  return store?.rankInBand === undefined ? store?.get(id)?.rank : store.rankInBand(id);
}

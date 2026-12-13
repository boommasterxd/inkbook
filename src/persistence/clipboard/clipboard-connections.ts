import {
  CLIPBOARD_SCHEMA_LIMITS,
  type ClipboardElementBodyV1,
  type InkElementV1,
  type ShapeAnchorV1,
} from "../../domain/schema/public";
import { isAnchorTarget, resolveShapeAnchor } from "../../domain/geometry/public";
import type { ClipboardResult } from "./types";
import { hasReachableDependencyCycle } from "../../domain/schema/dependency-cycle";

const failure = (message: string): ClipboardResult<never> => ({
  ok: false,
  error: { code: "invalid-schema", message },
});

export interface AggregateCounts {
  endpoints: number;
  fanout: Map<string, number>;
}

export const validateClipboardConnections = (
  body: Extract<ClipboardElementBodyV1, { kind: "line" | "arrow" }>,
  elements: ReadonlyMap<string, InkElementV1>,
  counts: AggregateCounts,
): ClipboardResult<void> => {
  for (const [connection, endpoint] of [
    [body.startConnection, body.start],
    [body.endConnection, body.end],
  ] as const) {
    if (connection === null) {
      continue;
    }
    const targetElement = elements.get(connection.targetClipId);
    if (
      targetElement === undefined ||
      !connectionMatches(targetElement, connection.anchor, endpoint)
    ) {
      return failure("Clipboard connection endpoint does not match its resolved anchor.");
    }
    counts.endpoints += 1;
    const targetFanout = (counts.fanout.get(connection.targetClipId) ?? 0) + 1;
    counts.fanout.set(connection.targetClipId, targetFanout);
    if (
      counts.endpoints > CLIPBOARD_SCHEMA_LIMITS.connectedEndpoints ||
      targetFanout > CLIPBOARD_SCHEMA_LIMITS.connectedEndpointsPerTarget
    ) {
      return failure("Clipboard connected-endpoint limits are exceeded.");
    }
  }
  return { ok: true, value: undefined };
};

export const hasClipboardConnectionCycle = (
  entries: readonly { readonly clipId: string; readonly body: ClipboardElementBodyV1 }[],
): boolean => {
  const bodies = new Map(entries.map(({ clipId, body }) => [clipId, body]));
  const roots = entries
    .filter(({ body }) => body.kind === "line" || body.kind === "arrow")
    .map(({ clipId }) => clipId);
  return hasReachableDependencyCycle(roots, (id) => clipboardConnectionDependencies(id, bodies));
};

const clipboardConnectionDependencies = (
  id: string,
  bodies: ReadonlyMap<string, ClipboardElementBodyV1>,
): readonly string[] => {
  const body = bodies.get(id);
  if (body?.kind !== "line" && body?.kind !== "arrow") {
    return [];
  }
  return [body.startConnection?.targetClipId, body.endConnection?.targetClipId].filter(
    (targetId): targetId is string => targetId !== undefined,
  );
};

const connectionMatches = (
  target: InkElementV1,
  anchor: ShapeAnchorV1,
  endpoint: { x: number; y: number },
): boolean => {
  if (!isAnchorTarget(target)) {
    return false;
  }
  const resolved = resolveShapeAnchor(target, anchor);
  return resolved !== null && Math.hypot(resolved.x - endpoint.x, resolved.y - endpoint.y) <= 0.001;
};

import type { InkElementV1, InkSnapshotV1, PageV1 } from "../schema/public";
import type { RenderBand } from "../commands/render-bands";
import type { SpatialBounds } from "../spatial/index";
import type { TextPaintGeometry } from "../geometry/text-paint-geometry";

type ElementId = string;

export interface ElementRank {
  band: RenderBand;
  rank: number;
}

export type DeepReadonly<T> = T extends (...arguments_: never[]) => unknown
  ? T
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type ImmutableInkElement = DeepReadonly<InkElementV1>;

export interface ElementRecord {
  readonly bounds: Readonly<SpatialBounds>;
  readonly element: ImmutableInkElement;
  readonly geometryVersion: number;
  readonly paintVersion: number;
  readonly textPaintGeometry?: TextPaintGeometry;
}

export const DELTA_DOMAINS = [
  "geometry",
  "paint",
  "order",
  "connection",
  "visibility",
  "interaction",
] as const;

export type DeltaDomain = (typeof DELTA_DOMAINS)[number];

interface ElementDelta {
  readonly after: ElementRecord | null;
  readonly before: ElementRecord | null;
  readonly domains: readonly DeltaDomain[];
  readonly id: ElementId;
}

export interface StoreDelta {
  readonly changes: readonly ElementDelta[];
  readonly dirtyBands: Readonly<Record<RenderBand, boolean>>;
  readonly geometryVersion: number;
  readonly paintVersion: number;
}

export interface EndpointReference {
  readonly endpoint: "start" | "end";
  readonly linearId: ElementId;
}

export interface ElementStoreInstrumentation {
  readonly pressureWindowCacheBytes: number;
  readonly pressureWindowCacheEntries: number;
  readonly pressureWindowCacheHits: number;
  readonly pressureWindowCacheEvictions: number;
  readonly anchorBuilds: number;
  readonly anchorCacheBytes: number;
  readonly anchorCacheEntries: number;
  readonly anchorCacheEvictions: number;
  readonly anchorCacheHits: number;
  readonly bandScans: number;
  readonly deltaEntries: number;
  readonly estimatedRetainedBytes: number;
  readonly fullStoreScans: number;
  readonly hydrationElementVisits: number;
  readonly hydrationYields: number;
  readonly identityChecks: number;
  readonly identityMatches: number;
  readonly publishedDeltas: number;
  readonly recordReplacements: number;
  readonly reverseDependencyVisits: number;
  readonly snapshotMaterializations: number;
  readonly timeSlicedIndexVisits: number;
  readonly timeSlicedReplacementYields: number;
}

export interface ElementStoreMemoryUsage {
  readonly selectionGeometryCacheBytes?: number;
  readonly pressurePathCacheBytes: number;
  readonly pressureWindowCacheBytes: number;
  readonly anchorCacheBytes: number;
  readonly modelBytes: number;
}

export interface StoreSliceScheduler {
  /** User edits reject changes to locked records; history and explicit lock commands omit it. */
  readonly protectLocked?: boolean;
  readonly isCancelled?: () => boolean;
  readonly shouldYield: () => boolean;
  readonly yieldControl: () => Promise<void>;
}

export interface TimeSlicedStoreResult {
  readonly delta: StoreDelta | null;
  readonly status: "cancelled" | "committed" | "noop";
}

export interface ElementReplacementHistoryData {
  readonly previous: readonly ImmutableInkElement[];
  readonly replacements: readonly ImmutableInkElement[];
  readonly payloadBytes: number;
}

export interface ElementReplacementCommitResult extends TimeSlicedStoreResult {
  readonly history: ElementReplacementHistoryData | null;
}

const PREPARED_ELEMENT_REPLACEMENT = Symbol("PreparedElementReplacement");

export interface PreparedElementReplacement {
  readonly [PREPARED_ELEMENT_REPLACEMENT]: true;
}

export function createPreparedElementReplacement(): PreparedElementReplacement {
  return Object.freeze<PreparedElementReplacement>({ [PREPARED_ELEMENT_REPLACEMENT]: true });
}

export interface PreparedElementReplacementResult {
  readonly status: "cancelled" | "noop" | "prepared";
  readonly token: PreparedElementReplacement | null;
  readonly historyPayloadBytes?: number;
}

export interface ElementMutation {
  readonly bands: Readonly<Record<RenderBand, readonly string[]>>;
  readonly elements?: readonly InkElementV1[];
  readonly removeIds?: readonly string[];
}

export interface AppliedElementMutation {
  readonly forward: ElementMutation;
  readonly payloadBytes: number;
  readonly reverse: ElementMutation;
  /** Opaque directions are accepted only by the retaining Store's prepareHistoryReplay. */
  readonly retainedOnly?: true;
}

export const RETAINED_ELEMENT_MUTATION = Symbol("RetainedElementMutation");

/** An opaque direction handle; its element payload is held privately by its Store. */
export interface RetainedElementMutation extends ElementMutation {
  readonly [RETAINED_ELEMENT_MUTATION]: true;
}

export interface AppliedRetainedElementMutation extends AppliedElementMutation {
  readonly forward: RetainedElementMutation;
  readonly reverse: RetainedElementMutation;
  readonly retainedOnly: true;
}

const PREPARED_ELEMENT_MUTATION = Symbol("PreparedElementMutation");

export interface PreparedElementMutation {
  readonly [PREPARED_ELEMENT_MUTATION]: true;
}

export function createPreparedElementMutation(): PreparedElementMutation {
  return Object.freeze<PreparedElementMutation>({ [PREPARED_ELEMENT_MUTATION]: true });
}

export interface PreparedElementMutationResult {
  readonly status: "cancelled" | "noop" | "prepared";
  readonly token: PreparedElementMutation | null;
}

export interface ElementMutationCommitResult extends TimeSlicedStoreResult {
  readonly transition: AppliedElementMutation | null;
}

export interface AppliedRemovalResult {
  readonly delta: StoreDelta;
  readonly transition: AppliedElementMutation;
}

export interface CreateOptions {
  readonly placement?: "back" | "front";
}

export interface SnapshotMaterialization {
  readonly page: PageV1;
  readonly revision: number;
  readonly version?: InkSnapshotV1["version"];
  readonly fontResources?: InkSnapshotV1["fontResources"];
  readonly imageResources?: InkSnapshotV1["imageResources"];
}

export type MaterializedSnapshot = InkSnapshotV1;
export type StoreDeltaListener = (delta: StoreDelta) => void;
export type ElementStyle = Exclude<InkElementV1, { kind: "image" }>["style"];

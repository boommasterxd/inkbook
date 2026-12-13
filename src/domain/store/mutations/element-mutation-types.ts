import type {
  AppliedElementMutation,
  ElementMutation,
  ElementRank,
  ElementRecord,
  EndpointReference,
  StoreDelta,
} from "../types";
import type { DocumentCapacity, DocumentCapacityPatch } from "../records/document-capacity";
import type { OwnedMutationHistory } from "./owned-mutation-history";
import type { PreparedSpatialMutation } from "../../spatial/mutation-preparation";
import type { RenderBand } from "../../commands/render-bands";
import type { StoreBands } from "./band-snapshots";
import type { UniformSpatialIndex } from "../../spatial/index";

export interface ElementMutationPlan {
  readonly applied: AppliedElementMutation;
  readonly bands: StoreBands;
  readonly capacityPatch: DocumentCapacityPatch;
  readonly delta: StoreDelta;
  readonly indexPatch: PreparedSpatialMutation;
  readonly ranks: Map<string, ElementRank>;
  readonly ranksComplete?: boolean;
  readonly records: Map<string, ElementRecord | null>;
  readonly ownedHistory: OwnedMutationHistory | undefined;
  readonly requested: ElementMutation;
}

export interface MutationSource {
  readonly capacity: DocumentCapacity;
  readonly index: UniformSpatialIndex<string>;
  readonly bands: Readonly<Record<RenderBand, readonly string[]>>;
  readonly geometryVersion: number;
  readonly paintVersion: number;
  readonly ranks?: ReadonlyMap<string, ElementRank>;
  readonly records: ReadonlyMap<string, ElementRecord>;
  readonly reverseConnections: ReadonlyMap<string, readonly EndpointReference[]>;
}

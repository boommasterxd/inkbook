import type { ElementFragments, RenderBand } from "./element-fragments";
import type {
  FontResourceV2,
  ImageResourceV3,
  InkElementV1,
  InkSnapshotV1,
  PageV1,
} from "../../../domain/schema/public";
import type { DocumentCodecResult } from "../types";
import type { ElementValidationDerivation } from "../../../domain/schema/public";
import type { EncodedByteBudget } from "./encoded-byte-budget";
import type { StrokeSampleEncodingCache } from "../metadata/stroke-sample-encoding-cache";

export interface RuntimeResetContext {
  readonly signal: AbortSignal;
  checkpoint(): Promise<void> | undefined;
}

export type CommitRuntimeReset = (
  context: RuntimeResetContext,
  encodings?: StrokeSampleEncodingCache,
) => Promise<DocumentCodecResult<InkSnapshotV1 | undefined>>;

export interface PreparedDelta {
  readonly changed: ReadonlyMap<string, InkElementV1>;
  readonly derivations: ReadonlyMap<string, ElementValidationDerivation>;
  readonly orders: Record<RenderBand, string[]>;
  readonly removed: ReadonlySet<string>;
  readonly page: PageV1;
}

export interface DocumentSerializationDelta {
  readonly imageResources?: readonly ImageResourceV3[];
  readonly fontResources?: readonly FontResourceV2[];
  readonly baseModelRevision: number;
  readonly changedElementDerivations?: readonly ElementValidationDerivation[];
  readonly changedElements?: readonly InkElementV1[];
  readonly modelRevision: number;
  readonly orderChanges?: Readonly<Partial<Record<RenderBand, readonly string[]>>>;
  readonly page?: PageV1;
  readonly removedIds?: readonly string[];
}

export interface FragmentSerializerInstrumentation {
  readonly backgroundBuilds: number;
  readonly shapeBuilds: number;
  readonly shapeCacheBytes: number;
  readonly shapeCacheElements: number;
  readonly retiredPointComparisons: number;
  readonly sampleEncodingBuilds: number;
  readonly sampleEncodingHits: number;
  readonly sampleEncodingCacheBytes: number;
  readonly sampleEncodingCacheElements: number;
  readonly cacheBytes: number;
  readonly cacheElements: number;
  readonly connectionTargetEntries: number;
  readonly derivedBoundsReuses: number;
  readonly fragmentBuilds: number;
  readonly fragmentHits: number;
  readonly fullValidationRuns: number;
  readonly incrementalValidationRuns: number;
}

export interface ElementAssembly {
  readonly canonicalMetadata: string[];
  readonly images: string;
  readonly content: string;
  readonly elements: InkElementV1[];
  readonly highlights: string;
  readonly maximumBottom: number | null;
  readonly metadata: string[];
}

export interface FragmentAssembly {
  readonly canonicalMetadata: string[];
  readonly image: ElementFragments[];
  readonly content: ElementFragments[];
  readonly elements: InkElementV1[];
  readonly highlight: ElementFragments[];
  readonly maximumBottom: number | null;
  readonly metadata: string[];
}

export type Background = { readonly background: string; readonly lockedHeight: number };

export interface SerializationBudgets {
  readonly metadata: EncodedByteBudget;
  readonly output: EncodedByteBudget;
}

export interface PreparedSerialization extends SerializationBudgets {
  readonly background: string;
  readonly lockedHeight: number;
  readonly metadataPrefix: string;
  readonly page: PageV1;
  readonly revision: number;
}

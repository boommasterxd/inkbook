/** Membership edits replace the published array and its count together. */
export interface MutableBandVisibility {
  count: number;
  ids: (string | undefined)[];
}

export interface BandVisibility {
  readonly count: number;
  readonly ids: readonly (string | undefined)[];
}

export interface VisibilityResult {
  readonly image: BandVisibility;
  readonly content: BandVisibility;
  readonly highlight: BandVisibility;
}

export interface VisibilityDelta {
  readonly entered: readonly string[];
  readonly exited: readonly string[];
}

export interface VisibilityQueryResult {
  readonly changed: boolean;
  readonly visibility: VisibilityResult;
  readonly delta?: VisibilityDelta;
  readonly pending?: boolean;
}

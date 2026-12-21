import type { MutableSceneInstrumentation, SceneStorePort } from "../types";
import type { Bounds } from "../../../domain/geometry/primitives";
import type { MountedSceneElement } from "../content/mounted-element";
import type { SceneDom } from "../scene-dom";
import type { SceneRunStrokeWidth } from "./selection-run-width";
import type { SelectionRunGroups } from "./selection-run-groups";
import type { SelectionRunPlan } from "./selection-run-plan";
import type { SelectionRunTargets } from "./selection-run-targets";
import type { SelectionRunTraces } from "./selection-run-traces";

export interface SelectionRunPorts {
  readonly dom: SceneDom;
  readonly mounted: ReadonlyMap<string, MountedSceneElement>;
  readonly store: SceneStorePort;
  readonly instrumentation: MutableSceneInstrumentation;
  readonly trace: (id: string) => SVGElement | undefined;
  readonly zoom: () => number;
  readonly visible: (id: string) => boolean;
  readonly viewport: () => Bounds | undefined;
  readonly visibilityPending: () => boolean;
  readonly syncTrace: (entry: MountedSceneElement) => void;
}
export interface SelectionRunFeedbackContext {
  readonly ports: SelectionRunPorts;
  readonly groups: SelectionRunGroups;
  readonly traces: SelectionRunTraces;
  readonly width: SceneRunStrokeWidth;
  readonly targets: SelectionRunTargets;
  readonly selection: () => ReadonlySet<string> | undefined;
  readonly plan: () => SelectionRunPlan | undefined;
  readonly exceptions: () => ReadonlySet<string>;
  readonly ready: () => boolean;
  readonly sourceValid: () => boolean;
  readonly grouped: (id: string) => boolean;
  readonly canRetain: () => boolean;
  readonly retaining: () => void;
  readonly finished: (hasSkipped: boolean) => void;
  readonly cleared: () => void;
}

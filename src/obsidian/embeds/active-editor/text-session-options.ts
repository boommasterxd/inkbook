import type * as TextGeometry from "./text-session-geometry";
import type { ActiveEditorHistory } from "./history";
import type { Bounds } from "../../../domain/geometry/public";
import type { EditableDocumentModel } from "../document-session/document-model-port";
import type { Localization } from "../../../domain/localization";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import type { TextDefaultsV2 } from "../../../domain/settings/types";
import type { TextFontLibraryPort } from "./text-preparation";
import type { TextSourceExtentLayout } from "./text-session-extent";
import type { TextTableUiPort } from "../../text/editor/text-table-controls";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface ActiveTextSessionOptions {
  readonly model: EditableDocumentModel;
  readonly history: ActiveEditorHistory;
  readonly renderer: SvgSceneRenderer;
  readonly ownerWindow: Window;
  readonly scheduler: WorkScheduler;
  readonly defaults: () => TextDefaultsV2;
  readonly library?: TextFontLibraryPort;
  readonly localization?: Localization;
  readonly tableUi?: TextTableUiPort;
  readonly onSelection: (selection: ReadonlySet<string>) => void;
  readonly onStateChanged: () => void;
  readonly onHeightChanged?: TextGeometry.TextHeightChanged;
  readonly onError: (error: unknown) => void;
  readonly onFinished?: () => void;
  readonly onRevealBounds?: (bounds: Bounds) => void;
  readonly onScrollInterrupt?: () => void;
  readonly sourceExtentLayout?: TextSourceExtentLayout;
  readonly onPointerDown?: (event: PointerEvent) => boolean;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly reconcileHostLayout?: (callback: () => void) => void;
}

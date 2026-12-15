import type { InkImportJournal } from "../../import/types";
import type { Localization } from "../../../domain/localization";
import type { MotionPreference } from "../../../rendering/motion/transitions";
import type { ObsidianInkImportService } from "../../import/service";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

export interface InkImportDialogOptions {
  readonly localization: Localization;
  readonly service: Pick<
    ObsidianInkImportService,
    "scan" | "apply" | "history" | "details" | "undo" | "cleanup"
  >;
  readonly readMotion: () => MotionPreference;
  readonly observeMotion?: (listener: () => void) => () => void;
  readonly workScheduler: (ownerWindow: Window | null) => WorkScheduler;
  readonly signal?: AbortSignal | undefined;
  readonly initialJournal?: InkImportJournal | undefined;
  readonly onClose?: () => void;
  readonly closeOwnerOnNoteOpen?: (() => void) | undefined;
}

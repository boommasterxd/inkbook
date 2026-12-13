import type { Localization, MessageKey } from "../../../domain/localization";
import type { InkImportJournal } from "../../import/types";
import { Setting } from "obsidian";

type RecoveryAction = "undo" | "cleanup";

const RECOVERY_ACTIONS = {
  undo: {
    name: "import.embeds",
    label: "import.undo",
    description: "import.undoDescription",
    title: "import.undoConfirm",
    confirmation: "import.undoConfirmDescription",
    submit: "import.restore",
    pending: "import.undoPending",
  },
  cleanup: {
    name: "import.originals",
    label: "import.cleanup",
    description: "import.cleanupDescription",
    title: "import.cleanupConfirm",
    confirmation: "import.cleanupConfirmDescription",
    submit: "import.trash",
    pending: "import.cleanupPending",
  },
} as const satisfies Record<RecoveryAction, Record<string, MessageKey>>;

export function renderImportRecoveryActions(
  body: HTMLElement,
  journal: InkImportJournal,
  localization: Localization,
  confirm: (action: RecoveryAction) => void,
): void {
  if (journal.status === "undone" || journal.unreadable === true) {
    return;
  }
  const { t } = localization;
  for (const action of ["undo", "cleanup"] as const) {
    const { name, description, label } = RECOVERY_ACTIONS[action];
    new Setting(body)
      .setName(t(name))
      .setDesc(t(description))
      .addButton((button) => button.setButtonText(t(label)).onClick(() => confirm(action)));
  }
}

export function renderImportRecoveryConfirmation(
  body: HTMLElement,
  action: RecoveryAction,
  localization: Localization,
) {
  const { title, confirmation, submit, pending } = RECOVERY_ACTIONS[action];
  body.createEl("h3", { text: localization.t(title) });
  body.createEl("p", { text: localization.t(confirmation) });
  return { label: localization.t(submit), pending };
}

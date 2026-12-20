import type {
  FontChoiceDropdownOptions,
  FontOptionPreviewPort,
} from "../menus/font-choice-dropdown";
import { type Keymap, setIcon } from "obsidian";

import {
  type NativeControlFeedbackOptions,
  registerNativeControlFeedback,
} from "../menus/feedback/native-control-feedback";
import { SettingsWriteFeedback } from "./settings-write-feedback";
import type { StyleControl } from "../menus/editor-menu-types";
import { createEnglishLocalization } from "../../domain/localization";
import { createSettingsValidationMotion } from "./settings-validation-motion";
import type { createStyleControlSync } from "../menus/style-control-sync";
import { createStyleMenuContent } from "../menus/style-menu-content";

export interface SettingsControlContentOptions extends NativeControlFeedbackOptions {
  readonly workScheduler?: FontChoiceDropdownOptions["workScheduler"] | undefined;
  readonly keymap?: Pick<Keymap, "pushScope" | "popScope"> | undefined;
  readonly fontPreviews?: FontOptionPreviewPort | undefined;
  readonly fontManagementAction?: FontChoiceDropdownOptions["fontManagementAction"];
  readonly controls: () => readonly StyleControl[];
  readonly descriptions: Readonly<Record<string, string>>;
  readonly externalCopy?: { readonly headingId: string; readonly descriptionId: string };
  readonly idPrefix: string;
  readonly onChange: (controlId: string, value: boolean | number | string) => Promise<void>;
  readonly ownerDocument: Document;
}

export function renderSettingsControlContent(
  container: HTMLElement,
  options: SettingsControlContentOptions,
): () => void {
  const content = prepareSettingsControlContent(container, options);
  content.activate();
  return content.dispose;
}

export function prepareSettingsControlContent(
  container: HTMLElement,
  options: SettingsControlContentOptions,
) {
  let validation: ReturnType<typeof createSettingsValidationMotion> | undefined;
  let releaseFeedback: ReturnType<typeof registerNativeControlFeedback> | undefined;
  const activations: Array<() => void> = [];
  const cleanups: (() => void)[] = [];
  let active = false;
  let disposed = false;
  const bindings = createControlBindings(
    options,
    (id, message) => {
      const error = errors.get(id);
      if (error !== undefined) {
        validation?.set(error, message);
      }
    },
    () => releaseFeedback?.refresh(),
  );
  const controls = options.controls();
  const fragment = createStyleMenuContent({
    ...bindings.handlers,
    workScheduler: options.workScheduler,
    ...(options.t === undefined ? {} : { t: options.t }),
    settingsCopy: {
      descriptions: options.descriptions,
      headingId: options.externalCopy?.headingId,
    },
    controls,
    fontPreviews: options.fontPreviews,
    fontManagementAction: options.fontManagementAction,
    keymap: options.keymap,
    registerCleanup: (cleanup) => cleanups.push(cleanup),
    registerActivation: (activate) => activations.push(activate),
    numberInputMode: "reject",
    ownerDocument: options.ownerDocument,
    renderIcon: (element, icon) => setIcon(element, icon),
  });
  const errors = installControlAccessibility(
    fragment,
    controls,
    options.idPrefix,
    options.externalCopy?.descriptionId,
  );
  container.replaceChildren(fragment);
  return {
    sync: bindings.sync,
    activate: () => {
      if (active || disposed) {
        return;
      }
      active = true;
      validation = createSettingsValidationMotion(container, options);
      for (const activate of activations) {
        activate();
      }
      releaseFeedback = registerNativeControlFeedback(container, options);
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      bindings.dispose();
      releaseFeedback?.();
      validation?.dispose();
      for (const cleanup of cleanups) {
        cleanup();
      }
    },
  };
}

/** A save in another window must not interrupt a newer edit in this one. */
function createControlBindings(
  options: SettingsControlContentOptions,
  setError: (id: string, message: string) => void,
  refresh: () => void,
) {
  const writes = new SettingsWriteFeedback(options.t);
  const pending = new Set<string>();
  let project: ReturnType<typeof createStyleControlSync> | undefined;
  const settle = (controlId: string, restore = false): void => {
    pending.delete(controlId);
    const saved = options.controls().filter(({ id }) => id === controlId);
    project?.(saved, restore ? controlId : undefined);
    if (restore) {
      refresh();
    }
  };
  return {
    handlers: {
      registerStyleSync: (sync: ReturnType<typeof createStyleControlSync>) => {
        project = sync;
      },
      onChange: (id: string, value: boolean | number | string) => {
        pending.add(id);
        void writes.run(id, () => options.onChange(id, value), {
          error: (message) => setError(id, message),
          saved: () => settle(id),
          restore: () => settle(id, true),
        });
      },
      onInvalidValue: (id: string) => {
        writes.invalidate(id);
        pending.delete(id);
        setError(id, (options.t ?? createEnglishLocalization().t)("settings.invalidValue"));
      },
    },
    sync: (controls: readonly StyleControl[]) => {
      const idle = controls.filter(({ id }) => !pending.has(id));
      project?.(idle);
      refresh();
    },
    dispose: () => writes.dispose(),
  };
}

function installControlAccessibility(
  fragment: DocumentFragment,
  controls: readonly StyleControl[],
  idPrefix: string,
  externalDescriptionId?: string,
): Map<string, HTMLElement> {
  const errors = new Map<string, HTMLElement>();
  for (const control of controls) {
    const section = fragment.querySelector<HTMLElement>(`[data-control="${control.id}"]`);
    if (section === null) {
      continue;
    }
    section.classList.add("inkbook-settings-validation-surface");
    const description = section.querySelector<HTMLElement>(".inkbook-menu-control-description");
    const error = section.createDiv({ cls: "inkbook-settings-control-error" });
    const descriptionId = `${idPrefix}-${control.id}-description`;
    const errorId = `${idPrefix}-${control.id}-error`;
    if (description !== null) {
      description.id = descriptionId;
    }
    error.id = errorId;
    error.hidden = true;
    error.setAttribute("aria-live", "polite");
    const describedBy = [externalDescriptionId ?? description?.id, errorId]
      .filter(Boolean)
      .join(" ");
    for (const element of section.querySelectorAll<HTMLElement>("button, input")) {
      element.setAttribute(
        "aria-describedby",
        [element.getAttribute("aria-describedby"), describedBy].filter(Boolean).join(" "),
      );
    }
    errors.set(control.id, error);
  }
  return errors;
}

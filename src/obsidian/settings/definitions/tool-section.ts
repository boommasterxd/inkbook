import type {
  FontChoiceDropdownOptions,
  FontOptionPreviewPort,
} from "../../menus/font-choice-dropdown";
import type {
  InkbookDeviceSettingsV2,
  StartupToolV1,
  ToolDefaultsV1,
} from "../../../domain/settings";
import type { Keymap, Setting, SettingDefinitionRender } from "obsidian";

import type { StyleChoiceOption, StyleControl } from "../../menus/editor-menu-types";
import { type Translator, createEnglishLocalization } from "../../../domain/localization";
import type { NativeControlFeedbackOptions } from "../../menus/feedback/native-control-feedback";
import type { SettingsControlKey } from "../control-values";
import { SettingsPanelMotion } from "../settings-panel-motion";
import { SettingsViewState } from "../settings-view-state";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { createSettingsDisclosure } from "../settings-disclosure";
import { createToolPreview } from "./tool-preview";
import { createToolStyleControls } from "../../menus/tool-style-controls";
import { isReducedMotion } from "../../../rendering/motion/transitions";
import { prepareSettingsControlContent } from "../settings-control-content";

export interface ToolSectionSpec {
  readonly controlDescriptions: Readonly<Record<string, string>>;
  readonly controlKeys: Readonly<Record<string, SettingsControlKey>>;
  readonly description: string;
  readonly name: string;
  readonly tool: StartupToolV1;
}

export type ToolSavedListener = (tool: StartupToolV1, defaults: ToolDefaultsV1) => void;

export interface ToolSectionValues {
  readonly keymap?: Pick<Keymap, "pushScope" | "popScope"> | undefined;
  readonly createFontPreviews?: (document: Document) => FontOptionPreviewPort & { dispose(): void };
  readonly fontManagementAction?: FontChoiceDropdownOptions["fontManagementAction"];
  readonly t?: Translator;
  readonly viewState?: SettingsViewState;
  readonly observeMotion?: NativeControlFeedbackOptions["observeMotion"];
  readonly workScheduler: (ownerWindow: Window | null) => WorkScheduler;
  readonly getDefaults: () => ToolDefaultsV1;
  readonly getTextFontOptions?: () => readonly StyleChoiceOption[];
  readonly getMotion: () => InkbookDeviceSettingsV2["motion"];
  readonly observeSaved: (listener: ToolSavedListener) => () => void;
  readonly set: (tool: StartupToolV1, key: SettingsControlKey, value: unknown) => Promise<void>;
}

export function toolSectionDefinition(
  spec: ToolSectionSpec,
  values: ToolSectionValues,
  defaults: ToolDefaultsV1,
): SettingDefinitionRender {
  return {
    name: spec.name,
    desc: spec.description,
    render: (setting) => renderToolSection(setting, spec, values, defaults),
  };
}

function renderToolSection(
  setting: Setting,
  spec: ToolSectionSpec,
  values: ToolSectionValues,
  defaults: ToolDefaultsV1,
): () => void {
  setting.settingEl.replaceChildren();
  setting.settingEl.classList.add("inkbook-settings-tool-row");
  const panelId = `inkbook-settings-tool-${spec.tool}`;
  const viewState = values.viewState ?? new SettingsViewState();
  const stateKey = `tool:${spec.tool}`;
  const initiallyExpanded = viewState.expandedSections.has(stateKey);
  const disclosure = createSettingsDisclosure(setting.settingEl, {
    description: spec.description,
    deferDescriptionUntilExpanded: true,
    expanded: initiallyExpanded,
    panelId,
    readMotion: values.getMotion,
    ...(values.observeMotion === undefined ? {} : { observeMotion: values.observeMotion }),
    title: spec.name,
    prepareContent: () => controls.prepare(panelContent),
  });
  const { content: panelContent, panel, trigger, setExpanded, dispose } = disclosure;
  const preview = createToolPreview(
    disclosure,
    spec.tool,
    values.t ?? createEnglishLocalization().t,
    values.getTextFontOptions,
  );
  preview(defaults);
  const controls = createDeferredToolControls(setting.settingEl, spec, values, panelId);
  const unsubscribe = values.observeSaved((tool, current) => {
    if (spec.tool === tool) {
      preview(current);
      controls.sync(current);
    }
  });
  if (initiallyExpanded) {
    controls.activate(panelContent);
  }
  const panelMotion = new SettingsPanelMotion(panel, values.getMotion, values.observeMotion);
  const toggle = (): void => {
    const expanded = trigger.getAttribute("aria-expanded") !== "true";
    if (expanded) {
      controls.activate(panelContent);
      viewState.expandedSections.add(stateKey);
    } else {
      viewState.expandedSections.delete(stateKey);
    }
    trigger.setAttribute("aria-expanded", String(expanded));
    setExpanded(
      expanded,
      isReducedMotion(
        values.getMotion(),
        panel.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    );
    panelMotion.setExpanded(expanded);
  };
  trigger.addEventListener("click", toggle);
  return () => {
    unsubscribe();
    trigger.removeEventListener("click", toggle);
    controls.dispose();
    dispose();
    panelMotion.dispose();
  };
}

function createDeferredToolControls(
  owner: HTMLElement,
  spec: ToolSectionSpec,
  values: ToolSectionValues,
  panelId: string,
) {
  let prepared: ReturnType<typeof prepareSettingsControlContent> | undefined;
  let preparedValues: string | undefined;
  let controlsRoot: HTMLElement | undefined;
  let active = false;
  let disposed = false;
  let previews: ReturnType<NonNullable<ToolSectionValues["createFontPreviews"]>> | undefined;
  const prepare = (container: HTMLElement, current = toolSectionControls(spec, values)): void => {
    if (disposed || active) {
      return;
    }
    const identity = JSON.stringify(current);
    if (preparedValues === identity) {
      return;
    }
    prepared?.dispose();
    controlsRoot?.remove();
    controlsRoot = container.createDiv({ cls: "inkbook-settings-tool-controls" });
    preparedValues = identity;
    prepared = prepareSettingsControlContent(controlsRoot, {
      workScheduler: values.workScheduler(owner.ownerDocument.defaultView),
      fontPreviews: {
        acquire: (element, family) => {
          previews ??= values.createFontPreviews?.(owner.ownerDocument);
          return previews?.acquire(element, family) ?? (() => undefined);
        },
      },
      fontManagementAction: spec.tool === "text" ? values.fontManagementAction : undefined,
      keymap: values.keymap,
      ...(values.t === undefined ? {} : { t: values.t }),
      controls: () => (active ? toolSectionControls(spec, values) : current),
      descriptions: spec.controlDescriptions,
      idPrefix: panelId,
      onChange: (controlId, value) => setToolControl(spec, values, controlId, value),
      ownerDocument: owner.ownerDocument,
      readMotion: values.getMotion,
      ...(values.observeMotion === undefined ? {} : { observeMotion: values.observeMotion }),
    });
  };
  return {
    sync: (defaults: ToolDefaultsV1): void => {
      if (active && !disposed) {
        prepared?.sync(toolSectionControls(spec, values, defaults));
      }
    },
    prepare: (container: HTMLElement): void => {
      if (!disposed && !active && prepared === undefined) {
        prepare(container);
      }
    },
    activate: (container: HTMLElement): void => {
      if (disposed || active) {
        return;
      }
      prepare(container);
      active = true;
      prepared?.activate();
    },
    dispose: (): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      prepared?.dispose();
      previews?.dispose();
    },
  };
}

function toolSectionControls(
  spec: ToolSectionSpec,
  values: ToolSectionValues,
  defaults = values.getDefaults(),
): readonly StyleControl[] {
  return createToolStyleControls(
    defaults,
    spec.tool,
    values.t,
    spec.tool === "text" ? values.getTextFontOptions?.() : undefined,
  );
}

function setToolControl(
  spec: ToolSectionSpec,
  values: ToolSectionValues,
  controlId: string,
  value: boolean | number | string,
): Promise<void> {
  const key = spec.controlKeys[controlId];
  return key === undefined
    ? Promise.reject(new RangeError(`Missing settings key for ${spec.tool}.${controlId}.`))
    : values.set(spec.tool, key, value);
}

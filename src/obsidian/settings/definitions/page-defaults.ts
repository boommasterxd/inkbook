import { BACKGROUND_TYPES, LINE_SPACINGS } from "../../../domain/settings";
import type {
  BackgroundMenuState,
  BackgroundSpacing,
  BackgroundType,
  StyleControl,
} from "../../menus/editor-menu-types";
import {
  type NativeControlFeedbackOptions,
  registerNativeControlFeedback,
} from "../../menus/feedback/native-control-feedback";

import {
  type Setting,
  type SettingDefinitionGroup,
  type SettingDefinitionRender,
  setIcon,
} from "obsidian";
import { type Translator, createEnglishLocalization } from "../../../domain/localization";
import { createSettingsHeading, createSettingsVisualControlRow } from "../settings-row";
import type { SettingsControlKey } from "../control-values";
import { SettingsWriteFeedback } from "../settings-write-feedback";
import { createBackgroundMenuContent } from "../../menus/background-menu-content";
import { createSettingsLayoutMotion } from "../settings-layout-motion";
import { createSettingsValidationMotion } from "../settings-validation-motion";
import { renderSettingsControlContent } from "../settings-control-content";
import { resetAction } from "./definition-helpers";

const SPACINGS = ["s", "m", "l", "xl"] as const satisfies readonly BackgroundSpacing[];

export interface PageDefaultsValues extends NativeControlFeedbackOptions {
  readonly t?: Translator;
  readonly get: (key: SettingsControlKey) => unknown;
  readonly set: (key: SettingsControlKey, value: unknown) => Promise<void>;
}

interface BackgroundRenderContext {
  readonly content: HTMLElement;
  readonly descriptionId: string;
  readonly error: HTMLElement;
  readonly validation: ReturnType<typeof createSettingsValidationMotion>;
  readonly writes: SettingsWriteFeedback;
  readonly ownerDocument: Document;
  readonly state: {
    disposed: boolean;
    mutateLayout?: (update: () => void) => void;
    restoreMenu?: (state: BackgroundMenuState) => void;
    releaseFeedback?: () => void;
    menu: BackgroundMenuState;
  };
  readonly values: PageDefaultsValues;
}

export function pageDefaultsGroup(
  values: PageDefaultsValues,
  reset: () => void | Promise<void>,
): SettingDefinitionGroup<SettingsControlKey> {
  const t = values.t ?? createEnglishLocalization().t;
  return {
    type: "group",
    heading: t("settings.controls.pageDefaults"),
    cls: "inkbook-settings-page-group",
    items: [
      backgroundDefinition(values),
      bufferDefinition(values),
      resetAction(t("settings.controls.resetGroup"), reset, t),
    ],
  };
}

function backgroundDefinition(values: PageDefaultsValues): SettingDefinitionRender {
  const t = values.t ?? createEnglishLocalization().t;
  return {
    name: t("settings.controls.background"),
    desc: t("settings.controls.backgroundHelp"),
    aliases: [
      t("settings.controls.none"),
      t("settings.controls.lines"),
      t("settings.controls.dots"),
      t("settings.controls.squares"),
      t("settings.controls.spacing"),
    ],
    render: (setting) => renderBackgroundSetting(setting, values),
  };
}

function renderBackgroundSetting(setting: Setting, values: PageDefaultsValues): () => void {
  const t = values.t ?? createEnglishLocalization().t;
  setting.settingEl.replaceChildren();
  setting.settingEl.classList.add(
    "inkbook-settings-visual-row",
    "inkbook-settings-background-row",
    "inkbook-settings-validation-surface",
  );
  const { descriptionId } = createSettingsHeading(
    setting.settingEl,
    t("settings.controls.background"),
    t("settings.controls.backgroundPatternHelp"),
  );
  const content = setting.settingEl.createDiv({ cls: "inkbook-settings-background-content" });
  const error = setting.settingEl.createDiv({ cls: "inkbook-settings-control-error" });
  error.id = "inkbook-setting-background-error";
  error.setAttribute("aria-live", "polite");
  error.hidden = true;
  const context: BackgroundRenderContext = {
    content,
    descriptionId,
    error,
    validation: createSettingsValidationMotion(content, values),
    writes: new SettingsWriteFeedback(values.t),
    ownerDocument: setting.settingEl.ownerDocument,
    state: { disposed: false, menu: backgroundState(values) },
    values,
  };
  renderBackgroundMenu(context);
  const layout = createSettingsLayoutMotion(content, values.readMotion, values.observeMotion);
  context.state.mutateLayout = layout.mutate;
  return () => {
    context.state.disposed = true;
    context.writes.dispose();
    context.state.releaseFeedback?.();
    context.validation.dispose();
    layout.dispose();
  };
}

function renderBackgroundMenu(context: BackgroundRenderContext): void {
  context.state.releaseFeedback?.();
  context.content.replaceChildren(
    createBackgroundMenuContent({
      ...(context.values.t === undefined ? {} : { t: context.values.t }),
      controlDescriptionId: `${context.descriptionId} ${context.error.id}`,
      getState: () => context.state.menu,
      initialState: context.state.menu,
      mutateLayout: (update) => {
        if (context.state.disposed) {
          return;
        }
        if (context.state.mutateLayout === undefined) {
          update();
        } else {
          context.state.mutateLayout(update);
        }
      },
      onSpacingChange: (spacing) => changeBackgroundSpacing(context, spacing),
      onSpacingPreview: (spacing) => {
        context.state.menu = { ...context.state.menu, spacing };
      },
      onTypeChange: (type) => changeBackgroundType(context, type),
      ownerDocument: context.ownerDocument,
      renderIcon: (element, icon) => setIcon(element, icon),
      registerUpdate: (update) => {
        context.state.restoreMenu = update;
      },
    }),
  );
  context.state.releaseFeedback = registerNativeControlFeedback(context.content, context.values);
}

function changeBackgroundSpacing(
  context: BackgroundRenderContext,
  spacing: BackgroundSpacing,
): void {
  context.state.menu = { ...context.state.menu, spacing };
  if (context.state.menu.type === "none") {
    return;
  }
  context.validation.set(context.error, "");
  commitBackgroundValue(
    context,
    `pageDefaults.backgroundSpacing.${context.state.menu.type}`,
    spacingValue(spacing),
  );
}

function changeBackgroundType(context: BackgroundRenderContext, type: BackgroundType): void {
  context.state.menu = stateForType(context.values, type);
  context.validation.set(context.error, "");
  commitBackgroundValue(context, "pageDefaults.backgroundType", type);
}

function commitBackgroundValue(
  context: BackgroundRenderContext,
  key: SettingsControlKey,
  value: unknown,
): void {
  const t = context.values.t ?? createEnglishLocalization().t;
  void context.writes.run(key, () => context.values.set(key, value), {
    error: (message) => context.validation.set(context.error, message),
    failureMessage: t("settings.controls.backgroundSaveFailed"),
    restore: () => recoverBackground(context),
  });
}

function recoverBackground(context: BackgroundRenderContext): void {
  context.state.menu = backgroundState(context.values);
  context.state.restoreMenu?.(context.state.menu);
}

function bufferDefinition(values: PageDefaultsValues): SettingDefinitionRender {
  const t = values.t ?? createEnglishLocalization().t;
  return {
    name: t("settings.controls.pageBuffer"),
    desc: t("settings.controls.bufferHelp"),
    render: (setting) => {
      const { content, copy } = createSettingsVisualControlRow(
        setting,
        t("settings.controls.pageBuffer"),
        t("settings.controls.bufferHelp"),
      );
      return renderSettingsControlContent(content, {
        ...(values.t === undefined ? {} : { t: values.t }),
        controls: () => [bufferControl(values)],
        descriptions: {},
        externalCopy: copy,
        idPrefix: "inkbook-setting-page-buffer",
        onChange: (_controlId, value) => values.set("pageDefaults.activeBufferLines", value),
        ownerDocument: setting.settingEl.ownerDocument,
        readMotion: values.readMotion,
        ...(values.observeMotion === undefined ? {} : { observeMotion: values.observeMotion }),
      });
    },
  };
}

function bufferControl(values: PageDefaultsValues): StyleControl {
  const t = values.t ?? createEnglishLocalization().t;
  return {
    id: "active-buffer-lines",
    kind: "number",
    label: t("settings.controls.pageBuffer"),
    min: 1,
    max: 8,
    step: 1,
    value: Number(values.get("pageDefaults.activeBufferLines")),
  };
}

function backgroundState(values: PageDefaultsValues): BackgroundMenuState {
  const value = values.get("pageDefaults.backgroundType");
  return stateForType(values, BACKGROUND_TYPES.find((type) => type === value) ?? "none");
}

function stateForType(values: PageDefaultsValues, type: BackgroundType): BackgroundMenuState {
  if (type === "none") {
    return { type, spacing: null };
  }
  const value = Number(values.get(`pageDefaults.backgroundSpacing.${type}`));
  const index = LINE_SPACINGS.findIndex((spacing) => spacing === value);
  return { type, spacing: SPACINGS[index < 0 ? 0 : index] ?? "s" };
}

function spacingValue(spacing: BackgroundSpacing): (typeof LINE_SPACINGS)[number] {
  return LINE_SPACINGS[SPACINGS.indexOf(spacing)] ?? LINE_SPACINGS[0];
}

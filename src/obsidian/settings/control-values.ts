import {
  type ColorV1,
  type InkbookDeviceSettingsV2,
  type InkbookSettingsV4,
  loadDeviceSettings,
  loadSettings,
} from "../../domain/settings";
import { BUILT_IN_COLORS } from "../../domain/settings/defaults";
import { InkbookSettingsStore } from "./storage";
import { isRecord } from "../../domain/settings/validation";

type VaultControlKey =
  | "copyTextFieldsAsText"
  | "startupTool"
  | "selectionHighlightsEnabled"
  | "refreshRatePreference"
  | "filePlacement.mode"
  | "filePlacement.folder"
  | `snapping.${keyof InkbookSettingsV4["snapping"]}`
  | `holdToShape.${keyof InkbookSettingsV4["holdToShape"]}`
  | `pageDefaults.${"backgroundType" | "activeBufferLines" | "lockedBufferLines"}`
  | `pageDefaults.backgroundSpacing.${"lines" | "dots" | "squares"}`
  | `toolDefaults.select.${"area" | "inclusion"}`
  | `toolDefaults.text.${keyof InkbookSettingsV4["toolDefaults"]["text"]}`
  | `toolDefaults.pen.${"color" | "width" | "opacity" | "pressureEnabled" | "holdToShapeEnabled"}`
  | `toolDefaults.${"line" | "arrow"}.snappingEnabled`
  | `toolDefaults.${"highlighter" | "straightHighlighter"}.${"color" | "width" | "opacity"}`
  | "toolDefaults.eraser.radius"
  | `toolDefaults.shapes.${keyof InkbookSettingsV4["toolDefaults"]["shapes"]}.${
      | "outlineColor"
      | "outlineWidth"
      | "outlineStyle"
      | "outlineOpacity"
      | "fillColor"
      | "fillOpacity"}`
  | `toolDefaults.arrow.${"startNode" | "endNode"}`
  | "toolDefaults.coordinateSystem.dimension"
  | "toolDefaults.table.columns";

type DeviceControlKey =
  | `device.${Exclude<
      keyof InkbookDeviceSettingsV2,
      "keyboardShortcuts" | "penTapInsertion" | "version"
    >}`
  | "device.penTapInsertionEnabled";
export type SettingsControlKey = VaultControlKey | DeviceControlKey;

const COLOR_VALUES = new Map<string, ColorV1 | null>([
  ["none", null],
  ...BUILT_IN_COLORS.map(
    (color) => [color.type === "theme-text" ? "theme-text" : color.value, color] as const,
  ),
]);

const NUMERIC_KEY_SUFFIXES = [
  ".holdDurationMs",
  ".jitterTolerancePx",
  ".scrollPreloadMarginPx",
  ".width",
  ".fontSize",
  ".opacity",
  ".backgroundOpacity",
  ".outlineWidth",
  ".radius",
  ".columns",
  ".activeBufferLines",
  ".lockedBufferLines",
  ".lines",
  ".dots",
  ".squares",
];

function getNested(root: object, path: string): unknown {
  return path.split(".").reduce<unknown>((value, segment) => {
    if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, segment)) {
      return undefined;
    }
    return value[segment];
  }, root);
}

function setNested(root: object, path: string, value: unknown): void {
  const segments = path.split(".");
  const leaf = segments.pop();
  let target: unknown = root;
  for (const segment of segments) {
    if (!isRecord(target) || !Object.prototype.hasOwnProperty.call(target, segment)) {
      throw new Error("Invalid setting key");
    }
    target = target[segment];
  }
  if (
    !isRecord(target) ||
    leaf === undefined ||
    !Object.prototype.hasOwnProperty.call(target, leaf)
  ) {
    throw new Error("Invalid setting key");
  }
  target[leaf] = value;
}

function controlValue(value: unknown): unknown {
  if (value === null) {
    return "none";
  }
  if (isRecord(value)) {
    if (value.type === "theme-text") {
      return "theme-text";
    }
    if (value.type === "rgba") {
      return value.value;
    }
  }
  return value;
}

function domainValue(key: string, value: unknown): unknown {
  if (key === "refreshRatePreference") {
    return value === "auto" ? value : Number(value);
  }
  if (key.endsWith("Color") || key.endsWith(".color")) {
    return COLOR_VALUES.get(String(value));
  }
  if (NUMERIC_KEY_SUFFIXES.some((suffix) => key.endsWith(suffix))) {
    return Number(value);
  }
  return value;
}

export class SettingsControlValues {
  public constructor(private readonly store: InkbookSettingsStore) {}

  public get(key: string): unknown {
    if (key === "device.penTapInsertionEnabled") {
      return this.store.getDeviceSettings().penTapInsertion === "handwriting";
    }
    const path = key.startsWith("device.") ? key.slice(7) : key;
    const root = key.startsWith("device.")
      ? this.store.getDeviceSettings()
      : this.store.getVaultSettings();
    if (
      key === "filePlacement.folder" &&
      !("folder" in this.store.getVaultSettings().filePlacement)
    ) {
      return "";
    }
    return controlValue(getNested(root, path));
  }

  public async set(key: string, value: unknown): Promise<void> {
    if (key.startsWith("device.")) {
      const candidate = structuredClone(this.store.getDeviceSettings());
      if (key === "device.penTapInsertionEnabled") {
        candidate.penTapInsertion = value === true ? "handwriting" : "off";
      } else {
        setNested(candidate, key.slice(7), domainValue(key, value));
      }
      const loaded = loadDeviceSettings(candidate);
      if (loaded.diagnostics.length > 0) {
        throw new Error("Invalid setting value");
      }
      this.store.replaceDeviceSettings(loaded.value);
      return;
    }

    await this.store.updateVaultSettings((candidate) => {
      if (key === "filePlacement.mode") {
        if (value === "custom-vault-folder") {
          candidate.filePlacement = { mode: value, folder: "Inkbook" };
        } else if (value === "obsidian-attachment-folder" || value === "note-folder") {
          candidate.filePlacement = { mode: value };
        } else {
          throw new Error("Invalid setting value");
        }
      } else if (key === "filePlacement.folder") {
        candidate.filePlacement = { mode: "custom-vault-folder", folder: String(value) };
      } else {
        setNested(candidate, key, domainValue(key, value));
      }
      const loaded = loadSettings(candidate);
      if (loaded.diagnostics.length > 0) {
        throw new Error("Invalid setting value");
      }
      return loaded.value;
    });
  }
}

import { type App, Platform } from "obsidian";

import {
  type KeyboardShortcutBindingV1,
  type ShortcutModifierV1,
  canonicalShortcutKey,
} from "../../../domain/settings/index";
import { isRecord } from "../../../domain/settings/validation";

export interface ObsidianHotkeyBinding {
  readonly key: string;
  readonly modifiers: readonly string[];
}

export interface ObsidianHotkeyAccess {
  findConflict(binding: KeyboardShortcutBindingV1): string | undefined;
  readBindings(): ReadonlyMap<string, readonly ObsidianHotkeyBinding[]>;
}

interface PrivateHotkeyManager {
  readonly customKeys?: unknown;
  readonly defaultKeys?: unknown;
}

interface EffectiveHotkey {
  readonly commandId: string;
  readonly hotkey: ObsidianHotkeyBinding;
}

export function createObsidianHotkeyAccess(app: App): ObsidianHotkeyAccess {
  return {
    findConflict: (binding) => findObsidianHotkeyConflict(app, binding),
    readBindings: () => readObsidianHotkeyBindings(app),
  };
}

export function findObsidianHotkeyConflict(
  app: App,
  binding: KeyboardShortcutBindingV1,
): string | undefined {
  const manager = readHotkeyManager(app);
  if (manager === undefined) {
    return undefined;
  }
  for (const entry of effectiveHotkeys(manager)) {
    if (samePhysicalBinding(binding, entry.hotkey)) {
      return entry.commandId;
    }
  }
  return undefined;
}

export function readObsidianHotkeyBindings(
  app: App,
): ReadonlyMap<string, readonly ObsidianHotkeyBinding[]> {
  const manager = readHotkeyManager(app);
  if (manager === undefined) {
    return new Map();
  }
  return effectiveHotkeyMap(manager);
}

function readHotkeyManager(app: App): PrivateHotkeyManager | undefined {
  if ("hotkeyManager" in app && isRecord(app.hotkeyManager)) {
    return app.hotkeyManager;
  }
  return undefined;
}

function effectiveHotkeys(manager: PrivateHotkeyManager): EffectiveHotkey[] {
  const result: EffectiveHotkey[] = [];
  for (const [commandId, hotkeys] of effectiveHotkeyMap(manager)) {
    for (const hotkey of hotkeys) {
      result.push({ commandId, hotkey });
    }
  }
  return result;
}

function effectiveHotkeyMap(
  manager: PrivateHotkeyManager,
): ReadonlyMap<string, readonly ObsidianHotkeyBinding[]> {
  const defaults = hotkeyMap(manager.defaultKeys);
  const custom = hotkeyMap(manager.customKeys);
  for (const [commandId, hotkeys] of custom) {
    defaults.set(commandId, hotkeys);
  }
  return defaults;
}

function hotkeyMap(value: unknown): Map<string, readonly ObsidianHotkeyBinding[]> {
  const result = new Map<string, readonly ObsidianHotkeyBinding[]>();
  if (!isRecord(value)) {
    return result;
  }
  for (const [commandId, candidate] of Object.entries(value)) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    if (!candidate.every(isHotkey)) {
      continue;
    }
    result.set(
      commandId,
      candidate.map((hotkey) => ({
        key: hotkey.key,
        modifiers: [...hotkey.modifiers],
      })),
    );
  }
  return result;
}

function isHotkey(value: unknown): value is ObsidianHotkeyBinding {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    Array.isArray(value.modifiers) &&
    value.modifiers.every((modifier) => typeof modifier === "string")
  );
}

function samePhysicalBinding(
  binding: KeyboardShortcutBindingV1,
  hotkey: ObsidianHotkeyBinding,
): boolean {
  if (canonicalShortcutKey(hotkey.key) !== canonicalShortcutKey(binding.key)) {
    return false;
  }
  const candidateModifiers = physicalModifiers(binding.modifiers);
  const hostModifiers = physicalObsidianModifiers(hotkey.modifiers);
  return candidateModifiers.every((active, index) => active === hostModifiers[index]);
}

function physicalModifiers(modifiers: readonly ShortcutModifierV1[]): readonly boolean[] {
  return [
    modifiers.includes("ctrl") || (!Platform.isMacOS && modifiers.includes("mod")),
    modifiers.includes("meta") || (Platform.isMacOS && modifiers.includes("mod")),
    modifiers.includes("shift"),
    modifiers.includes("alt"),
  ];
}

function physicalObsidianModifiers(modifiers: readonly string[]): readonly boolean[] {
  return [
    modifiers.includes("Ctrl") || (!Platform.isMacOS && modifiers.includes("Mod")),
    modifiers.includes("Meta") || (Platform.isMacOS && modifiers.includes("Mod")),
    modifiers.includes("Shift"),
    modifiers.includes("Alt"),
  ];
}

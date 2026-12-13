import type { SettingsDiagnostic, TextDefaultsV2 } from "./types";
import { validateTextStyleValue } from "./text-style-values";

export function loadTextDefaults(
  input: unknown,
  fallback: TextDefaultsV2,
  diagnostics: SettingsDiagnostic[],
): TextDefaultsV2 {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.keys(input).length !== Object.keys(fallback).length ||
    Object.keys(fallback).some((key) => !(key in input))
  ) {
    diagnostics.push({ code: "settings.invalid-field", path: "toolDefaults.text" });
    return structuredClone(fallback);
  }
  const result = structuredClone(fallback);
  const fallbackEntries: [string, unknown][] = Object.entries(fallback);
  for (const [key, fallbackValue] of fallbackEntries) {
    const candidate: unknown = Reflect.get(input, key);
    const valid = validateTextStyleValue(key, candidate);
    if (!valid) {
      diagnostics.push({ code: "settings.invalid-field", path: `toolDefaults.text.${key}` });
    }
    const value = valid ? candidate : fallbackValue;
    Object.assign(result, { [key]: value });
  }
  return result;
}

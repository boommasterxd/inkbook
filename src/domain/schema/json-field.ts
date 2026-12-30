/** Write a unique JSON field on a fresh record without invoking inherited setters. */
export function writeJsonField(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key in target) {
    // In particular, "__proto__" is data and must never mutate the record's prototype.
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  } else {
    target[key] = value;
  }
}

const WINDOWS_ABSOLUTE_PATH = /^[a-zA-Z]:[\\/]/u;

export type ValidatedVaultPath = string & { readonly __vaultPath: unique symbol };

function isCanonicalVaultPath(value: string): value is ValidatedVaultPath {
  return (
    value.length > 0 &&
    !/[\\\0]/u.test(value) &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

export function validateVaultPath(value: string): ValidatedVaultPath | null {
  if (value.length === 0 || value.includes("\0")) {
    return null;
  }

  const normalizedSeparators = value.replaceAll("\\", "/");
  if (
    normalizedSeparators.startsWith("/") ||
    WINDOWS_ABSOLUTE_PATH.test(value) ||
    normalizedSeparators.split("/").some((segment) => segment === "..")
  ) {
    return null;
  }

  const normalized = normalizedSeparators
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");

  return isCanonicalVaultPath(normalized) ? normalized : null;
}

export function parentVaultPath(path: ValidatedVaultPath): ValidatedVaultPath | null {
  const separator = path.lastIndexOf("/");
  const parent = path.slice(0, separator);
  return separator >= 0 && isCanonicalVaultPath(parent) ? parent : null;
}

export function withVaultSvgSuffix(path: ValidatedVaultPath, suffix: string): ValidatedVaultPath {
  const base = path.toLowerCase().endsWith(".svg") ? path.slice(0, -4) : path;
  const result = `${base}${suffix}`;
  if (!isCanonicalVaultPath(result)) {
    throw new Error("invalid-vault-path-suffix");
  }
  return result;
}

export function joinVaultPath(
  parent: ValidatedVaultPath | null,
  child: string,
): ValidatedVaultPath | null {
  return validateVaultPath(parent === null ? child : `${parent}/${child}`);
}

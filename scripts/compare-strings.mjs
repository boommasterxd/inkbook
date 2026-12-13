/** Preserve the UTF-16 order used by default string sorting on every runner. */
export function compareStrings(left, right) {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

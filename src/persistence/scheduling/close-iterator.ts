/** Close an unfinished iterator without supplying or observing its completion value. */
export function closeIterator(iterator: Iterator<unknown, unknown>): void {
  iterator.return?.();
}

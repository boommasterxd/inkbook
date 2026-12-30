/** Both halves of an unlock step must settle before cancellation releases their inputs. */
export async function prepareDuringUnlock<T>(
  signal: AbortSignal,
  publish: (shared: AbortSignal) => void | Promise<void>,
  prepare: (shared: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const cancel = new AbortController();
  const shared = AbortSignal.any([signal, cancel.signal]);
  let publication: void | Promise<void> = undefined;
  let preparation: Promise<T> | undefined;
  try {
    publication = publish(shared);
    preparation = prepare(shared);
    const [, result] = await Promise.all([publication, preparation]);
    shared.throwIfAborted();
    return result;
  } catch (error) {
    cancel.abort();
    await Promise.allSettled([publication, preparation]);
    throw error;
  }
}

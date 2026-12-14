import { parseSync, rawTransferSupported } from "oxc-parser";

const rawTransfer = rawTransferSupported();

export function parseSource(filename, source, options) {
  return parseSync(filename, source, { ...options, rawTransfer });
}

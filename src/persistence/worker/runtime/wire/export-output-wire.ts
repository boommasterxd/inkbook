import type { ExportSuccess } from "../../protocol";
import type { RuntimeWireSliceOptions } from "./element-wire-codec";
import { exclusiveTransferBytes } from "./transferable-bytes";

export interface ExportSuccessWireResult extends Omit<ExportSuccess, "output" | "type"> {
  readonly output: Uint8Array<ArrayBuffer>;
  readonly type: "export-success-wire";
}

export interface ExportWireTransfer {
  readonly transfer: readonly Transferable[];
  readonly value: ExportSuccessWireResult;
}

/** Adopts only the exact bytes already inspected through the owned worker channel. */
export function adoptExportSuccess(
  result: ExportSuccessWireResult,
  trusted: { readonly content: string; readonly outputHash: string },
): ExportSuccess {
  return {
    ...result,
    output: trusted.content,
    outputHash: trusted.outputHash,
    totalBytes: result.output.byteLength,
    type: "export-success",
  };
}

export function encodeExportSuccess(result: ExportSuccess): ExportWireTransfer {
  const bytes = exclusiveTransferBytes(
    typeof result.output === "string" ? new TextEncoder().encode(result.output) : result.output,
  );
  return {
    transfer: [bytes.buffer],
    value: { ...result, output: bytes, type: "export-success-wire" },
  };
}

export async function encodeExportSuccessChunked(
  result: ExportSuccess,
  options: RuntimeWireSliceOptions,
): Promise<ExportWireTransfer> {
  options.signal.throwIfAborted();
  const pending = options.checkpoint();
  if (pending !== undefined) {
    await pending;
  }
  options.signal.throwIfAborted();
  return encodeExportSuccess(result);
}

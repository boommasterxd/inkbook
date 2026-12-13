import { isNativeArrayBuffer } from "../../../serialization/transfer-array";

export function exclusiveTransferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return hasExclusiveTransferBuffer(bytes) ? bytes : new Uint8Array(bytes);
}

function hasExclusiveTransferBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  const { buffer } = bytes;
  return (
    isNativeArrayBuffer(buffer) && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength
  );
}

export function requireTransferableBuffer(bytes: ArrayBufferView): ArrayBuffer {
  const { buffer } = bytes;
  if (!isNativeArrayBuffer(buffer)) {
    throw new TypeError("Worker transfers require ordinary ArrayBuffer storage.");
  }
  return buffer;
}

import { CLIPBOARD_LIMITS, INKBOOK_CLIPBOARD_TEXT_PREFIX } from "../../../clipboard/constants";
import type {
  ClipboardPayloadSource,
  ClipboardResult,
  DecodedClipboard,
  EncodedClipboard,
} from "../../../clipboard/types";
import type { InkClipboardV1 } from "../../../../domain/schema/public";

const prefixBytes = new TextEncoder().encode(INKBOOK_CLIPBOARD_TEXT_PREFIX).byteLength;

/** Only the last worker-encoded selection is retained. Paste transfers fresh sample buffers. */
export class ValidatedClipboardCache {
  #entry: Pick<EncodedClipboard, "byteLength" | "compactJson" | "payload"> | undefined;

  public get jsonBytes(): number {
    return this.#entry?.byteLength ?? 0;
  }

  public clear(): void {
    this.#entry = undefined;
  }

  public remember(result: ClipboardResult<EncodedClipboard>): void {
    if (result.ok) {
      const { byteLength, compactJson, payload } = result.value;
      this.#entry = { byteLength, compactJson, payload };
    }
  }

  public match(input: string, source: ClipboardPayloadSource): DecodedClipboard | undefined {
    const entry = this.#entry;
    if (entry === undefined) {
      return undefined;
    }
    const { byteLength, compactJson, payload } = entry;
    if (source === "plain") {
      if (
        byteLength + prefixBytes > CLIPBOARD_LIMITS.totalInputBytes ||
        !input.startsWith(INKBOOK_CLIPBOARD_TEXT_PREFIX)
      ) {
        return undefined;
      }
      input = input.slice(INKBOOK_CLIPBOARD_TEXT_PREFIX.length);
    }
    return input === compactJson
      ? { ...encodedClipboard(payload, { byteLength, text: compactJson }), source }
      : undefined;
  }
}

export function encodedClipboard(
  payload: InkClipboardV1,
  { byteLength, text }: { byteLength: number; text: string },
): EncodedClipboard {
  return {
    byteLength,
    compactJson: text,
    customText: text,
    fingerprint: text,
    payload,
    plainText: `${INKBOOK_CLIPBOARD_TEXT_PREFIX}${text}`,
  };
}

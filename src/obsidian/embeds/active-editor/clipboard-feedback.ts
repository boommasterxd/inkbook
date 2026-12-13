import type { ClipboardControllerResult } from "./controller-clipboard";
import type { InkbookFeedbackCode } from "../../feedback";

export function feedbackForClipboardResult(
  result: ClipboardControllerResult,
): InkbookFeedbackCode | undefined {
  if (result.kind === "copied" || result.kind === "committed") {
    return undefined;
  }
  if (result.reason === "busy") {
    return "clipboard-operation-busy";
  }
  if (result.reason === "empty-selection") {
    return "clipboard-copy-failed";
  }
  if (result.reason === "encode-failed") {
    return "clipboard-copy-failed";
  }
  if (result.reason === "system-write-failed") {
    return "clipboard-copy-fallback";
  }
  if (result.reason === "plain-system-write-failed") {
    return "clipboard-copy-failed";
  }
  if (result.reason === "clipboard-read-failed") {
    return "clipboard-paste-read-failed";
  }
  if (result.reason === "invalid-payload") {
    return "clipboard-paste-invalid";
  }
  if (result.reason === "paste-failed") {
    return "clipboard-paste-failed";
  }
  if (result.reason === "stale-operation") {
    if (result.action === "cut") {
      return "cut-selection-changed";
    }
    return result.action === "paste" ? "clipboard-paste-stale" : "clipboard-copy-failed";
  }
  return undefined;
}

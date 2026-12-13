import { MARKDOWN_EMBED_LIMITS, findMarkdownInkbookEmbeds } from "../markdown-embed";
import {
  type StaticExportCandidate,
  correlateNativeExportCandidates,
  nativeExportImage,
} from "./native-export-candidates";
import { isElementNode, isHtmlElement } from "../embed-dom";
import type { EmbedIntegrationPorts } from "../presentation/presentation-port";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";

/** Only semantic HTML inside the supplied renderer root is inspected. */
export async function collectExportBlocks(
  root: HTMLElement,
  scheduler: WorkScheduler,
  signal: AbortSignal,
): Promise<HTMLElement[]> {
  const blocks: HTMLElement[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, 1, {
    acceptNode: (element) => {
      if (
        isElementNode(element) &&
        (["code", "pre", "svg"].includes(element.localName) ||
          element.hasAttribute("data-inkbook-export"))
      ) {
        return 2;
      }
      return 1;
    },
  });
  let current: Node | null = root;
  while (current !== null) {
    const pending = scheduler.checkpoint(signal, "background");
    if (pending !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
      await pending;
    }
    signal.throwIfAborted();
    if (
      isElementNode(current) &&
      isHtmlElement(current) &&
      nativeExportImage(current) !== undefined
    ) {
      blocks.push(current);
      if (blocks.length > MARKDOWN_EMBED_LIMITS.matches) {
        return [];
      }
    }
    current = walker.nextNode();
  }
  return blocks;
}

async function normalizeNativeDescriptions(
  candidates: Map<HTMLElement, StaticExportCandidate>,
  labels: Map<string, string>,
  normalizeLabel?: (label: string) => Promise<string>,
): Promise<void> {
  if (normalizeLabel === undefined) {
    return;
  }
  for (const [host, candidate] of candidates) {
    if (candidate.description === undefined) {
      continue;
    }
    const { description } = candidate;
    let normalized = labels.get(description);
    if (normalized === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Resolve each label before the next candidate reads the shared normalization cache.
      normalized = await normalizeLabel(description);
      labels.set(description, normalized);
    }
    candidates.set(host, { ...candidate, description: normalized });
  }
}

/** Correlation fails closed when escaped literals are indistinguishable from real embeds. */
export async function correlateExportCandidates(
  blocks: readonly HTMLElement[],
  source: string,
  sourcePath: string,
  resolve: EmbedIntegrationPorts["resolveDocument"],
  normalizeLabel?: (label: string) => Promise<string>,
): Promise<StaticExportCandidate[]> {
  const candidates = correlateNativeExportCandidates({
    blocks,
    references: findMarkdownInkbookEmbeds(source),
    sourcePath,
    resolve,
  });
  await normalizeNativeDescriptions(candidates, new Map(), normalizeLabel);
  // Earlier print fragments can move later blocks; planning must follow the rendered order.
  return blocks.flatMap((host) => {
    const candidate = candidates.get(host);
    return candidate === undefined ? [] : [candidate];
  });
}

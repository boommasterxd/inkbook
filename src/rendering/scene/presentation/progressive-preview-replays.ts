import type {
  CompletedPath,
  PendingPath,
  ProgressivePreviewTransform,
} from "./progressive-preview-request";
import type { InkElementV1 } from "../../../domain/schema/public";
import { ProgressivePreviewPath } from "../content/progressive-preview-path";
import { pathBytes } from "./preview-memory";

/** Keeps bounded completed paths available when their elements reenter the viewport. */
export class ProgressivePreviewReplays {
  public readonly pending = new Set<string>();
  readonly #entries = new Map<string, CompletedPath>();
  #bytes = 0;

  public constructor(private readonly maximumBytes: number) {}

  public get bytes(): number {
    return this.#bytes;
  }

  public get(id: string): CompletedPath | undefined {
    return this.#entries.get(id);
  }

  public next(
    elements: ReadonlyMap<string, InkElementV1>,
    feedback: ReadonlyMap<string, ProgressivePreviewTransform>,
    versions: ReadonlyMap<string, number>,
  ): PendingPath | undefined {
    const replayId = this.pending.values().next().value;
    if (replayId !== undefined) {
      this.pending.delete(replayId);
      const element = elements.get(replayId)!;
      return {
        element,
        feedback: feedback.get(replayId),
        path: new ProgressivePreviewPath(element),
        version: versions.get(replayId)!,
        pressureEnabled: element.kind === "stroke" && element.style.pressureEnabled,
        replay: true,
      };
    }
    return undefined;
  }

  public clear(): void {
    this.#entries.clear();
    this.pending.clear();
    this.#bytes = 0;
  }

  public retain(completed: CompletedPath): void {
    const { id } = completed.element;
    this.delete(id);
    this.#entries.set(id, completed);
    this.#bytes += pathBytes(completed.parts);
    while (this.#bytes > this.maximumBytes) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.delete(oldest);
    }
  }

  public delete(id: string): void {
    const previous = this.#entries.get(id);
    if (previous === undefined) {
      return;
    }
    this.#bytes -= pathBytes(previous.parts);
    this.#entries.delete(id);
  }
}

import type { IncrementalDocumentSerializer } from "../../../serialization/output/incremental-document-serializer";
import type { RuntimeSliceContext } from "../types";

const MAX_PREWARM_BYTES = 64 * 1024 * 1024;
const MAX_PREWARM_ELEMENTS = 20_000;

export class ModelCachePrewarm {
  #bytes = 0;
  #cachedElements = 0;
  #visitedElements = 0;
  #cursor = 0;

  public constructor(private readonly serializer: IncrementalDocumentSerializer) {}

  public get instrumentation() {
    return {
      prewarmedBytes: this.#bytes,
      prewarmedElements: this.#cachedElements,
      prewarmVisitedElements: this.#visitedElements,
    };
  }

  public reset(cursor = 0): void {
    this.#bytes = 0;
    this.#cachedElements = 0;
    this.#visitedElements = 0;
    this.#cursor = cursor;
  }

  public async prewarmOne(
    modelRevision: number | null,
    context: RuntimeSliceContext,
  ): Promise<boolean> {
    const elementCount = this.serializer.currentElementCount();
    const revision = this.serializer.currentRevision();
    if (
      revision === null ||
      revision !== modelRevision ||
      this.#cursor >= elementCount ||
      this.#visitedElements >= MAX_PREWARM_ELEMENTS ||
      this.#bytes >= MAX_PREWARM_BYTES
    ) {
      return false;
    }
    context.signal.throwIfAborted();
    const index = this.#cursor;
    this.#cursor += 1;
    this.#visitedElements += 1;
    const cachedBytes = await this.serializer.prewarmElementAtSliced(
      index,
      MAX_PREWARM_BYTES - this.#bytes,
      context,
    );
    if (cachedBytes !== null) {
      this.#cachedElements += 1;
      this.#bytes += cachedBytes;
    }
    const pending = context.checkpoint();
    if (pending !== undefined) {
      await pending;
    }
    return this.#cursor < elementCount;
  }
}

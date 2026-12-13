import { isHtmlImage } from "../embed-dom";

/** Coalesce preview source updates and retain one preparation per presentation. */
export class ActiveScenePreviewSource {
  #pendingPreviewSource: string | undefined;
  #sourcePreparation: Promise<void> | undefined;

  public constructor(
    private readonly preview: HTMLElement | undefined,
    private readonly loadSource?: (source: string) => Promise<void>,
    private readonly ensureMounted?: () => Promise<void>,
  ) {}

  public get pending(): boolean {
    return this.#pendingPreviewSource !== undefined || this.#sourcePreparation !== undefined;
  }

  public async ensurePreviewReady(): Promise<void> {
    do {
      // oxlint-disable-next-line no-await-in-loop -- Settle the latest source before checking whether its preview has mounted.
      await this.#prepareLatestSource();
      // oxlint-disable-next-line no-await-in-loop -- Mount the staged preview before checking for another source.
      await this.ensureMounted?.();
    } while (this.#pendingPreviewSource !== undefined);
  }

  #prepareLatestSource(): Promise<void> {
    if (this.#sourcePreparation !== undefined) {
      return this.#sourcePreparation;
    }
    if (this.#pendingPreviewSource === undefined) {
      return Promise.resolve();
    }
    const task = this.#drainPreviewSources().finally(() => {
      if (this.#sourcePreparation === task) {
        this.#sourcePreparation = undefined;
      }
    });
    this.#sourcePreparation = task;
    return task;
  }

  async #drainPreviewSources(): Promise<void> {
    while (this.#pendingPreviewSource !== undefined) {
      const source = this.#pendingPreviewSource;
      this.#pendingPreviewSource = undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop -- Only one source can be prepared for this presentation at a time.
        await this.#loadPreviewSource(source);
      } catch (error) {
        this.#pendingPreviewSource ??= source;
        throw error;
      }
    }
  }

  public setPreviewSource(source: string): Promise<void> {
    if (this.preview === undefined) {
      return Promise.resolve();
    }
    this.#pendingPreviewSource = source;
    return this.preview.hidden ? Promise.resolve() : this.#prepareLatestSource();
  }

  #loadPreviewSource(source: string): Promise<void> {
    const { preview } = this;
    if (preview === undefined) {
      return Promise.resolve();
    }
    if (this.loadSource !== undefined) {
      return this.loadSource(source);
    }
    if (!isHtmlImage(preview)) {
      return Promise.resolve();
    }
    preview.src = source;
    return typeof preview.decode === "function"
      ? preview.decode().catch(() => undefined)
      : Promise.resolve();
  }
}

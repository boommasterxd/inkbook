import type { ActiveTextSessionOptions } from "./text-session-options";

interface TextSessionState {
  readonly finish: () => Promise<boolean>;
  readonly isActive: () => boolean;
  readonly isDisposed: () => boolean;
}

/** Tracks exclusive text entry and holds export/interactive leases for pending edits. */
export class TextSessionOperations {
  readonly #leases = new Set<() => void>();
  #opening: Promise<boolean> | undefined;
  #unregisterExport: (() => void) | undefined;

  public constructor(
    private readonly options: Pick<ActiveTextSessionOptions, "model" | "history" | "onError">,
    private readonly state: TextSessionState,
  ) {}

  public get opening(): Promise<boolean> | undefined {
    return this.#opening;
  }

  public async start(operation: () => Promise<boolean>): Promise<boolean> {
    const { model, history, onError } = this.options;
    if (this.state.isDisposed() || this.#opening || history.isTraversing || history.isDisposed) {
      return false;
    }
    try {
      this.#unregisterExport ??= model.registerExportPreparation?.(async () => {
        if (!(await this.state.finish())) {
          throw new Error("Current text changes could not be prepared for export.");
        }
      });
    } catch (error) {
      onError(error);
      return false;
    }
    const release = this.lease();
    const opening = operation()
      .catch((error: unknown) => {
        if (!this.state.isDisposed()) {
          onError(error);
        }
        return false;
      })
      .finally(() => {
        release();
        this.#opening = undefined;
        if (!this.state.isActive()) {
          this.releaseExport();
        }
      });
    this.#opening = opening;
    return opening;
  }

  public releaseExport(): void {
    this.#unregisterExport?.();
    this.#unregisterExport = undefined;
  }

  public lease(): () => void {
    const releaseModel = this.options.model.beginInteractiveOperation?.();
    const release = () => {
      if (this.#leases.delete(release)) {
        releaseModel?.();
      }
    };
    this.#leases.add(release);
    return release;
  }

  public dispose(): void {
    this.releaseExport();
    for (const release of this.#leases) {
      release();
    }
  }
}

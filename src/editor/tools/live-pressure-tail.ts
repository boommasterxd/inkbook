import type { StrokeCenter } from "../../domain/geometry/stroke-path";
import { iteratePreparedPressureOutline } from "../../domain/geometry/pressure/pressure-outline";
import { serializePressureCapsules } from "../../domain/geometry/pressure/pressure-path-serialization";

/** Reuse exact interval paths from the preceding simplified live window only. */
export class LivePressureTail {
  #centers: readonly StrokeCenter[] = [];
  readonly #paths: string[] = [];
  readonly #independent: boolean[] = [];
  #characters = 0;

  public constructor(private readonly width: number) {}

  public path(centers: readonly StrokeCenter[]): string {
    let unchanged = 0;
    while (unchanged < this.#centers.length && unchanged < centers.length) {
      const before = this.#centers[unchanged]!;
      const after = centers[unchanged]!;
      if (before.x !== after.x || before.y !== after.y || before.pressure !== after.pressure) {
        break;
      }
      unchanged += 1;
    }
    // A strip depends only on its endpoints. A disk can be covered by the
    // next interval, including when it was suppressed in the previous frame.
    const lastPair = unchanged - 2;
    const firstBoundary = this.#independent[lastPair] ? lastPair + 1 : Math.max(0, lastPair);
    this.#centers = centers;
    this.#independent.length = firstBoundary;
    while (this.#paths.length > firstBoundary) {
      this.#characters -= this.#paths.pop()!.length;
    }
    for (const piece of iteratePreparedPressureOutline(centers, this.width, {
      firstBoundary,
      lastBoundary: null,
    })) {
      const path = piece === undefined ? "" : serializePressureCapsules([piece]);
      this.#independent.push(piece?.kind === "strip");
      this.#characters += path.length;
      this.#paths.push(path);
    }
    return this.#paths.join("");
  }

  public memoryUsage(): number {
    return this.#centers.length * 24 + this.#paths.length * 16 + this.#characters * 2;
  }
}

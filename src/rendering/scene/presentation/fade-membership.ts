import type { ElementFadeDirection } from "./element-fade-style";
import type { SceneImageFades } from "./scene-image-fades";

/** Retains each interruption gate while membership or painted roots reference its generation. */
export class FadeMembership {
  readonly #memberships = new Map<
    string,
    { direction: ElementFadeDirection; generation: number }
  >();
  readonly #generations = new Map<number, number>();
  readonly #styledGenerations = new Map<
    string,
    { targets: Array<number | undefined>; count: number }
  >();
  #styledGenerationCount = 0;
  #generation = 0;
  #interruptedThrough = -1;

  public constructor(
    private readonly membershipGate?: (generation: number, interrupted: boolean) => void,
  ) {}

  public direction(id: string): ElementFadeDirection | undefined {
    return this.#memberships.get(id)?.direction;
  }

  public styled(id: string): boolean {
    return this.#styledGenerations.has(id);
  }

  public memoryUsage(): number {
    return (
      (this.#memberships.size + this.#generations.size) * 48 +
      this.#styledGenerations.size * 40 +
      this.#styledGenerationCount * 32
    );
  }

  public retain(id: string, direction: ElementFadeDirection): number {
    this.#memberships.set(id, { direction, generation: this.#generation });
    this.#generations.set(this.#generation, (this.#generations.get(this.#generation) ?? 0) + 1);
    return this.#generation;
  }

  public interrupt(images: SceneImageFades): void {
    if (!this.#generations.has(this.#generation)) {
      return;
    }
    this.membershipGate?.(this.#generation, true);
    images.interrupt(this.#generation);
    this.#interruptedThrough = this.#generation;
    this.#generation += 1;
  }

  public interrupted(id: string): boolean {
    const membership = this.#memberships.get(id);
    return membership !== undefined && membership.generation <= this.#interruptedThrough;
  }

  public release(): void {
    for (const generation of this.#generations.keys()) {
      this.membershipGate?.(generation, false);
    }
    this.#generations.clear();
    this.#memberships.clear();
    this.#styledGenerations.clear();
    this.#styledGenerationCount = 0;
  }

  public releaseMembership(id: string): void {
    const membership = this.#memberships.get(id);
    if (membership === undefined) {
      return;
    }
    this.#memberships.delete(id);
    this.releaseGeneration(membership.generation);
  }
  public writeStyledGeneration(id: string, index: number, generation: number | undefined): void {
    let styles = this.#styledGenerations.get(id);
    const previous = styles?.targets[index];
    if (previous === generation) {
      return;
    }
    if (previous !== undefined) {
      styles!.count -= 1;
      this.#styledGenerationCount -= 1;
      this.releaseGeneration(previous);
    }
    if (generation !== undefined) {
      if (styles === undefined) {
        styles = { targets: [], count: 0 };
        this.#styledGenerations.set(id, styles);
      }
      styles.count += 1;
      this.#styledGenerationCount += 1;
      this.#generations.set(generation, (this.#generations.get(generation) ?? 0) + 1);
    }
    if (styles !== undefined) {
      styles.targets[index] = generation;
    }
    if (styles?.count === 0) {
      this.#styledGenerations.delete(id);
    }
  }
  public releaseStyledGenerations(id: string): void {
    const styles = this.#styledGenerations.get(id);
    if (styles === undefined) {
      return;
    }
    this.#styledGenerations.delete(id);
    this.#styledGenerationCount -= styles.count;
    for (const generation of styles.targets) {
      if (generation !== undefined) {
        this.releaseGeneration(generation);
      }
    }
  }
  private releaseGeneration(generation: number): void {
    const remaining = (this.#generations.get(generation) ?? 1) - 1;
    if (remaining > 0) {
      this.#generations.set(generation, remaining);
    } else {
      this.#generations.delete(generation);
      this.membershipGate?.(generation, false);
    }
  }
}

import { effectiveTransitionDuration } from "../../runtime/effective-motion";
import { playMenuMotion } from "../../menus/feedback/menu-motion";

/** Keeps the real step count available while the decorative line catches up. */
export class OnboardingProgress {
  readonly #element: HTMLElement;
  readonly #count: HTMLElement;
  readonly #fill: HTMLElement;
  #target = "";
  #cancel: (() => void) | undefined;

  public constructor(parent: HTMLElement) {
    this.#element = parent.createSpan({ cls: "inkbook-onboarding-progress" });
    this.#element.setAttribute("role", "progressbar");
    this.#element.setAttribute("aria-valuemin", "1");
    this.#count = this.#element.createSpan();
    this.#fill = this.#element.createSpan({ cls: "inkbook-onboarding-track" }).createSpan();
  }

  public update(step: number, total: number, label: string, value: string): void {
    this.#element.setAttribute("aria-label", label);
    this.#element.setAttribute("aria-valuemax", String(total));
    this.#element.setAttribute("aria-valuenow", String(step));
    this.#element.setAttribute("aria-valuetext", value);
    this.#count.textContent = `${step} / ${total}`;
    const target = `scaleX(${step / total})`;
    if (this.#target === target) {
      return;
    }
    const view = this.#fill.ownerDocument.defaultView!;
    const from = this.#cancel ? view.getComputedStyle(this.#fill).transform : this.#target;
    const duration = effectiveTransitionDuration(this.#element, view, "adaptiveMenu");
    this.#target = target;
    this.finish();
    if (from && duration > 0) {
      this.#cancel = playMenuMotion(this.#fill, { transform: [from, target] }, duration, () => {
        this.#cancel = undefined;
      });
    }
  }

  public finish(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#fill.style.transform = this.#target;
  }
}

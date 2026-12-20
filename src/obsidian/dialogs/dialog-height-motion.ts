import {
  type MotionPreference,
  STANDARD_EASING,
  getTransitionDuration,
  isReducedMotion,
} from "../../rendering/motion/transitions";
import { type ObserveMotion, observeEffectiveMotion } from "../runtime/effective-motion";
import { animateOwnedElement } from "../runtime/element-motion";

type DialogSize = Pick<CSSStyleDeclaration, "width" | "height">;

/** Retargets an owned dialog's visible size around complete synchronous mutations. */
export class DialogHeightMotion {
  readonly #surface: HTMLElement;
  readonly #readMotion: () => MotionPreference;
  readonly #width: string;
  readonly #widthPriority: string;
  readonly #height: string;
  readonly #heightPriority: string;
  readonly #releasePreference: () => void;
  #animation: ReturnType<typeof animateOwnedElement> | undefined;
  #depth = 0;
  #disposed = false;
  #frozen = false;

  public constructor(
    surface: HTMLElement,
    readMotion: () => MotionPreference,
    observeMotion?: ObserveMotion,
  ) {
    this.#surface = surface;
    this.#readMotion = readMotion;
    this.#width = surface.style.getPropertyValue("width");
    this.#widthPriority = surface.style.getPropertyPriority("width");
    this.#height = surface.style.getPropertyValue("height");
    this.#heightPriority = surface.style.getPropertyPriority("height");
    this.#releasePreference = observeEffectiveMotion(
      surface,
      readMotion,
      (reduced) => {
        if (reduced && !this.#disposed) {
          this.#settle();
        }
      },
      observeMotion,
    );
  }

  public mutate(update: () => void, target: "intrinsic" | "measured" = "intrinsic"): void {
    if (this.#disposed) {
      return;
    }
    if (this.#depth > 0 || this.#frozen) {
      update();
      return;
    }
    const ownerWindow = this.#surface.ownerDocument.defaultView;
    const animate =
      this.#surface.isConnected &&
      ownerWindow !== null &&
      (target === "measured" || ownerWindow.CSS?.supports("interpolate-size", "allow-keywords")) &&
      this.#duration() > 0;
    const current = animate ? this.#size(ownerWindow) : undefined;
    this.#settle();
    this.#depth += 1;
    try {
      update();
    } finally {
      this.#depth -= 1;
      if (current !== undefined && !this.#disposed && !this.#frozen && this.#duration() > 0) {
        this.#animate(current, target === "measured" ? this.#size(ownerWindow!) : undefined);
      } else if (!this.#disposed && !this.#frozen) {
        this.#restoreSize();
      }
    }
  }

  /** Keep the visible shell stable while its owner performs exit and content teardown. */
  public freeze(): void {
    if (this.#disposed || this.#frozen) {
      return;
    }
    const ownerWindow = this.#surface.ownerDocument.defaultView;
    const current =
      this.#surface.isConnected && ownerWindow !== null ? this.#size(ownerWindow) : undefined;
    this.#frozen = true;
    this.#stop();
    if (current !== undefined) {
      this.#surface.style.height = current.height;
      this.#surface.style.width = current.width;
    }
  }

  public dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#releasePreference();
    this.#settle();
  }

  #size(owner: Window) {
    const { width, height } = owner.getComputedStyle(this.#surface);
    return { width, height };
  }

  #animate(current: DialogSize, next?: DialogSize): void {
    const frames: Record<string, string[]> = {};
    if (next && current.width !== next.width) {
      frames.width = [current.width, next.width];
    }
    if (current.height !== next?.height) {
      frames.height = [current.height, next?.height ?? "auto"];
    }
    if (!frames.width && !frames.height) {
      return;
    }
    this.#surface.dataset.inkbookDialogResizing = "";
    const animation = animateOwnedElement(this.#surface, frames, {
      duration: this.#duration() / 1000,
      ease: STANDARD_EASING,
      onComplete: () => {
        if (this.#animation !== animation) {
          return;
        }
        this.#animation = undefined;
        this.#restoreSize();
      },
    });
    this.#animation = animation;
  }

  #duration(): number {
    const systemReduced =
      this.#surface.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches ?? false;
    return getTransitionDuration(
      "adaptiveMenu",
      isReducedMotion(this.#readMotion(), systemReduced),
    );
  }

  #settle(): void {
    this.#stop();
    this.#restoreSize();
  }

  #stop(): void {
    const animation = this.#animation;
    this.#animation = undefined;
    animation?.stop();
  }

  #restoreSize(): void {
    delete this.#surface.dataset.inkbookDialogResizing;
    this.#surface.style.setProperty("width", this.#width, this.#widthPriority);
    if (this.#height === "") {
      this.#surface.style.removeProperty("height");
    } else {
      this.#surface.style.setProperty("height", this.#height, this.#heightPriority);
    }
  }
}

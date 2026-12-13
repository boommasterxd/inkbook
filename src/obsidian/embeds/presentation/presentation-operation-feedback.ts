import {
  type PresentationFeedbackPositionLifecycle,
  createPresentationFeedbackPositionLifecycle,
} from "../../feedback";
import { Localization } from "../../../domain/localization";
import { OperationFeedbackLayer } from "./operation-feedback-layer";
import { STANDARD_EASING } from "../../../rendering/motion/transitions";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { animateOwnedElement } from "../../runtime/element-motion";
import { bindElementLanguage } from "../../../rendering/localization/element-language";
import { bindFeedbackPresentationStyle } from "../../feedback/window-feedback-host";
import { effectiveTransitionDuration } from "../../runtime/effective-motion";
import { isHtmlElement } from "../embed-dom";

import { setIcon } from "obsidian";

export const PRESENTATION_LOADING_FEEDBACK_DELAY_MS = 500;
export const PRESENTATION_OPENING_FEEDBACK_DELAY_MS = 250;
export const PRESENTATION_OPENING_FEEDBACK_MIN_VISIBLE_MS = 250;
export const PRESENTATION_SAVING_FEEDBACK_DELAY_MS = 150;

export type PresentationOperationKind = "loading" | "opening" | "saving";

export interface PresentationOperationFeedbackHandle {
  finish(mode?: "immediate"): void;
}

const FINISHED_FEEDBACK = Object.freeze({ finish: (): void => undefined });

export class PresentationOperationFeedback {
  #activeToken = 0;
  #disposed = false;
  #frame: number | undefined;
  #indicator: HTMLElement | undefined;
  #host: HTMLElement | undefined;
  #unbindStyle: (() => void) | undefined;
  #positioning: PresentationFeedbackPositionLifecycle | undefined;
  #visible = false;
  #spin: ReturnType<typeof animateOwnedElement> | undefined;
  #indicatorEntrance: ReturnType<typeof animateOwnedElement> | undefined;
  #kind: PresentationOperationKind | undefined;
  #shownAt: number | undefined;
  #settlingOpening = false;
  readonly #onDocumentVisibility = (): void => this.#syncSpin();
  readonly #motionQuery: MediaQueryList | undefined;
  readonly #motionChanged = (): void => {
    if (
      this.#settlingOpening &&
      effectiveTransitionDuration(this.#root, this.#ownerWindow, "styleChange") === 0
    ) {
      this.#clearCurrent();
      return;
    }
    this.#syncSpin();
    this.#backdrop.syncMotion();
  };
  readonly #backdrop: OperationFeedbackLayer;
  readonly #ownerWindow: NonNullable<Document["defaultView"]>;
  readonly #workScheduler: WorkScheduler;
  readonly #root: HTMLElement;
  readonly #onLoadingShown: (() => void) | undefined;
  #timer: number | undefined;
  readonly #disposeLocalization: () => void;
  readonly #disposeLanguage: () => void;

  public constructor(
    root: HTMLElement,
    onLoadingShown?: () => void,
    workScheduler?: WorkScheduler,
    private readonly localization: Localization = new Localization(),
  ) {
    const ownerWindow = root.ownerDocument.defaultView;
    if (ownerWindow === null) {
      throw new Error("Presentation feedback requires an owning window.");
    }
    this.#ownerWindow = ownerWindow;
    if (workScheduler === undefined) {
      throw new Error("Presentation feedback requires a work scheduler.");
    }
    this.#workScheduler = workScheduler;
    this.#root = root;
    this.#disposeLanguage = bindElementLanguage(root, localization);
    this.#backdrop = new OperationFeedbackLayer(root);
    this.#onLoadingShown = onLoadingShown;
    this.#motionQuery = ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.#motionQuery?.addEventListener("change", this.#motionChanged);
    this.#disposeLocalization = localization.subscribe(() => {
      if (this.#host !== undefined) {
        this.#host.lang = localization.language;
      }
      if (this.#kind !== undefined) {
        this.#indicator?.setAttribute("aria-label", this.#label(this.#kind));
      }
    });
  }

  public begin(kind: PresentationOperationKind): PresentationOperationFeedbackHandle {
    if (this.#disposed) {
      return FINISHED_FEEDBACK;
    }
    this.#clearCurrent();
    const token = ++this.#activeToken;
    this.#kind = kind;
    const delay = feedbackDelay(kind);
    this.#scheduleTimer(() => {
      if (kind === "saving") {
        this.#show(kind);
        return;
      }
      this.#frame = this.#workScheduler.requestFrame(() => {
        if (this.#disposed || token !== this.#activeToken) {
          return;
        }
        this.#frame = undefined;
        this.#show(kind);
      });
    }, delay);
    return { finish: (mode) => this.#finish(token, mode) };
  }

  public finish(mode?: "immediate"): void {
    if (this.#disposed) {
      return;
    }
    this.#activeToken += 1;
    this.#clearCurrent(mode !== "immediate");
  }

  #complete(): void {
    if (this.#disposed || this.#settlingOpening) {
      return;
    }
    this.#activeToken += 1;
    if (
      this.#kind === "opening" &&
      this.#shownAt !== undefined &&
      effectiveTransitionDuration(this.#root, this.#ownerWindow, "styleChange") > 0
    ) {
      this.#settlingOpening = true;
      this.#indicator?.setAttribute("aria-hidden", "true");
      const remaining = Math.max(
        0,
        PRESENTATION_OPENING_FEEDBACK_MIN_VISIBLE_MS - (this.#now() - this.#shownAt),
      );
      if (remaining === 0) {
        this.#fadeOpening();
      } else {
        this.#scheduleTimer(() => this.#fadeOpening(), remaining);
      }
      return;
    }
    this.#clearCurrent(true);
  }

  public dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#activeToken += 1;
    this.#clearCurrent();
    this.#motionQuery?.removeEventListener("change", this.#motionChanged);
    this.#disposeLocalization();
    this.#disposeLanguage();
  }

  #finish(token: number, mode?: "immediate"): void {
    if (this.#disposed || token !== this.#activeToken) {
      return;
    }
    if (mode === "immediate") {
      this.finish("immediate");
    } else {
      this.#complete();
    }
  }

  #show(kind: PresentationOperationKind): void {
    if (kind !== "saving") {
      this.#onLoadingShown?.();
    }
    const label = this.#label(kind);
    const indicator = this.#ownerWindow.createDiv({
      cls: "inkbook-operation-feedback",
    });
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-atomic", "true");
    indicator.setAttribute("aria-label", label);
    indicator.dataset.inkbookOperation = kind === "opening" ? "loading" : kind;
    const icon = indicator.createSpan({ cls: "inkbook-operation-feedback-icon" });
    icon.setAttribute("aria-hidden", "true");
    setIcon(icon, "loader-circle");
    this.#indicator = indicator;
    this.#root.ownerDocument.addEventListener("visibilitychange", this.#onDocumentVisibility);
    const host = this.#ensureHost();
    host.appendChild(indicator);
    const backdrop = this.#backdrop.show();
    this.#positioning = createPresentationFeedbackPositionLifecycle(
      indicator,
      this.#root,
      "center",
      this.#workScheduler,
      {
        viewportHost: host,
        backdrop,
        onVisibilityChanged: (visible) => {
          this.#visible = visible;
          this.#syncSpin();
        },
      },
    );
    if (kind === "opening") {
      this.#shownAt = this.#now();
      this.#revealIndicator(indicator);
    }
    this.#syncSpin();
  }

  #label(kind: PresentationOperationKind): string {
    return this.localization.t(
      kind === "saving" ? "presentation.operation.saving" : "presentation.operation.loading",
    );
  }

  #now(): number {
    return this.#ownerWindow.performance?.now() ?? performance.now();
  }

  #scheduleTimer(callback: () => void, delay: number): void {
    const token = this.#activeToken;
    this.#timer = this.#ownerWindow.setTimeout(() => {
      if (this.#disposed || token !== this.#activeToken) {
        return;
      }
      this.#timer = undefined;
      callback();
    }, delay);
  }

  #fadeOpening(): void {
    const indicator = this.#indicator;
    const duration = effectiveTransitionDuration(
      this.#root,
      this.#ownerWindow,
      "conditionalToolbarControl",
    );
    if (indicator === undefined || duration === 0 || typeof indicator.animate !== "function") {
      this.#clearCurrent();
      return;
    }
    const opacity = Number.parseFloat(this.#ownerWindow.getComputedStyle(indicator).opacity);
    this.#indicatorEntrance?.cancel();
    this.#indicatorEntrance = animateOwnedElement(
      indicator,
      { opacity: [Number.isFinite(opacity) ? opacity : 1, 0] },
      { duration: duration / 1000, ease: [...STANDARD_EASING] },
    );
    void this.#indicatorEntrance.finished.catch(() => undefined);
    this.#backdrop.hide(() => this.#clearCurrent());
  }

  #ensureHost(): HTMLElement {
    if (this.#host !== undefined) {
      return this.#host;
    }
    const host = this.#ownerWindow.createDiv({
      cls: "inkbook-root inkbook-operation-feedback-host",
    });
    this.#host = host;
    host.lang = this.localization.language;
    this.#unbindStyle = bindFeedbackPresentationStyle(host, this.#root, this.#motionChanged);
    return host;
  }

  #revealIndicator(indicator: HTMLElement): void {
    const duration = effectiveTransitionDuration(indicator, this.#ownerWindow, "styleChange");
    if (duration === 0 || typeof indicator.animate !== "function") {
      return;
    }
    this.#indicatorEntrance = animateOwnedElement(
      indicator,
      { opacity: [0, 1] },
      { duration: duration / 1000, ease: [...STANDARD_EASING] },
    );
    void this.#indicatorEntrance.finished.catch(() => undefined);
  }

  #syncSpin(): void {
    const icon = this.#indicator?.firstElementChild;
    if (!isHtmlElement(icon)) {
      return;
    }
    const motionAllowed = effectiveTransitionDuration(icon, this.#ownerWindow, "styleChange") > 0;
    if (!motionAllowed) {
      this.#indicatorEntrance?.cancel();
      this.#indicatorEntrance = undefined;
      this.#indicator?.style.removeProperty("opacity");
    }
    if (!motionAllowed || !this.#visible || icon.ownerDocument.hidden) {
      if (this.#spin === undefined) {
        return;
      }
      this.#spin.cancel();
      this.#spin = undefined;
      icon.style.removeProperty("rotate");
      return;
    }
    if (this.#spin !== undefined || typeof icon.animate !== "function") {
      return;
    }
    this.#spin = animateOwnedElement(
      icon,
      { rotate: ["0deg", "360deg"] },
      {
        duration: 0.8,
        ease: "linear",
        repeat: Infinity,
      },
    );
    for (const native of icon.getAnimations()) {
      void native.finished.catch(() => undefined);
    }
    void this.#spin.finished.catch(() => undefined);
  }

  #clearCurrent(animateBackdrop = false): void {
    this.#kind = undefined;
    this.#shownAt = undefined;
    this.#settlingOpening = false;
    this.#visible = false;
    if (this.#indicator !== undefined) {
      this.#root.ownerDocument.removeEventListener("visibilitychange", this.#onDocumentVisibility);
    }
    const unbindStyle = this.#unbindStyle;
    this.#unbindStyle = undefined;
    const positioning = this.#positioning;
    this.#positioning = undefined;
    const release = () => {
      positioning?.dispose();
      unbindStyle?.();
    };
    if (animateBackdrop) {
      positioning?.retireSurface?.();
      this.#backdrop.hide(release);
    } else {
      this.#backdrop.dispose();
      release();
    }
    this.#spin?.cancel();
    this.#spin = undefined;
    this.#indicatorEntrance?.cancel();
    this.#indicatorEntrance = undefined;
    if (this.#timer !== undefined) {
      this.#ownerWindow.clearTimeout(this.#timer);
    }
    this.#timer = undefined;
    if (this.#frame !== undefined) {
      this.#workScheduler.cancelFrame(this.#frame);
    }
    this.#frame = undefined;
    this.#host?.remove();
    this.#host = undefined;
    this.#indicator?.remove();
    this.#indicator = undefined;
  }
}

function feedbackDelay(kind: PresentationOperationKind): number {
  if (kind === "opening") {
    return PRESENTATION_OPENING_FEEDBACK_DELAY_MS;
  }
  return kind === "loading"
    ? PRESENTATION_LOADING_FEEDBACK_DELAY_MS
    : PRESENTATION_SAVING_FEEDBACK_DELAY_MS;
}

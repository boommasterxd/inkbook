import type { ActiveEditorControllerOptions } from "./controller-types";
import type { BrowserScrollElement } from "../../scrolling/index";
import type { InkbookEditorChromeProps } from "../../../rendering/ui/editor-chrome-types";
import { OnboardingTour } from "./onboarding-tour";
import type { ToolbarState } from "../../../rendering/ui/toolbar-types";

type OnboardingOptions = Pick<
  ActiveEditorControllerOptions,
  | "localization"
  | "container"
  | "deviceSettings"
  | "keymap"
  | "model"
  | "onboardingPreference"
  | "onFeedback"
  | "onStateChanged"
  | "renderer"
  | "renderIcon"
  | "workScheduler"
>;

/** Offers the one-time invitation only on empty paper without visiting document elements. */
export class ActiveEditorOnboarding {
  readonly #options: OnboardingOptions;
  readonly #root: HTMLElement;
  readonly #tour: OnboardingTour;
  #dismissed: boolean;
  #enabled = false;
  #offered = false;
  #visible = false;
  #unsubscribeContent: (() => void) | undefined;
  readonly #invitation: NonNullable<InkbookEditorChromeProps["onboarding"]>;

  public constructor(options: OnboardingOptions, scrollOwner: () => BrowserScrollElement) {
    this.#options = options;
    this.#invitation = {
      container: options.container,
      onStart: () => this.open(),
      onDismiss: () => this.#dismiss(),
    };
    this.#dismissed = options.deviceSettings.onboardingDismissed;
    this.#root = options.container.closest<HTMLElement>(".inkbook-root") ?? options.container;
    this.#tour = new OnboardingTour({
      localization: options.localization,
      root: this.#root,
      canvasInputSurface: options.renderer.inputSurface,
      workScheduler: options.workScheduler,
      scrollOwner,
      renderIcon: options.renderIcon,
      background: {
        setMinimumBlockSize: (minimum) => options.renderer.setMinimumBackgroundBlockSize(minimum),
        readCommitProof: () => options.renderer.sceneCommitProof,
      },
      onStateChanged: options.onStateChanged,
      ...(options.keymap === undefined ? {} : { keymap: options.keymap }),
    });
    this.#unsubscribeContent = options.model.store.subscribe(() => {
      if (!this.#enabled || options.model.store.size === 0) {
        return;
      }
      if (this.#visible) {
        this.#dismiss();
      }
      this.#tour.close(false);
    });
  }

  public get available(): boolean {
    return this.#enabled && this.#options.model.store.size === 0;
  }

  public get invitation(): InkbookEditorChromeProps["onboarding"] {
    return this.#enabled && this.#visible ? this.#invitation : undefined;
  }

  public withTourPreview(state: ToolbarState): ToolbarState {
    return { ...state, onboardingContextPreview: this.#tour.contextPreview };
  }

  public setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
    if (!enabled) {
      this.#hideInvitation();
      this.#tour.close();
      return;
    }
    if (
      this.#options.model.store.size > 0 ||
      this.#offered ||
      !this.#options.onboardingPreference?.claimInvitation()
    ) {
      return;
    }
    this.#offered = true;
    this.#visible = true;
    this.#tour.showInvitation(true);
    this.#rememberInvitation();
  }

  public readonly open = (): void => {
    if (!this.available) {
      return;
    }
    this.#tour.open(
      this.#root.querySelector<HTMLElement>('[data-inkbook-action="overflow"]') ?? undefined,
    );
    this.#dismiss();
  };

  public updateDismissed(dismissed: boolean): void {
    this.#dismissed = dismissed;
  }

  public dispose(): void {
    this.#enabled = false;
    this.#visible = false;
    this.#unsubscribeContent?.();
    this.#unsubscribeContent = undefined;
    this.#tour.dispose();
  }

  #dismiss(): void {
    this.#rememberInvitation();
    this.#hideInvitation();
    this.#options.onStateChanged();
  }

  #hideInvitation(): void {
    this.#visible = false;
    this.#tour.showInvitation(false);
  }

  #rememberInvitation(): void {
    if (this.#dismissed) {
      return;
    }
    try {
      this.#options.onboardingPreference?.dismiss();
      this.#dismissed = true;
    } catch {
      this.#options.onFeedback("onboarding-preference-failed");
    }
  }
}

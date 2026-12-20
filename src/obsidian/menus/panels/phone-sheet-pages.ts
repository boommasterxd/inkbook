import type {
  AdaptivePanelContentLifecycle,
  PhoneSheetNavigation,
  PhoneSheetPage,
} from "./panel-page";
import { type Localization, createEnglishLocalization } from "../../../domain/localization";
import { menuDomWindow, setMenuSurfaceLabel } from "../menu-dom";
import type { AdaptivePanelLayout } from "./adaptive-panel-layout";
import { playMenuMotion } from "../feedback/menu-motion";

interface PhoneSheetPagesOptions {
  readonly localization?: Localization | undefined;
  readonly scroll: HTMLElement;
  readonly surface: HTMLElement;
  readonly layer: HTMLElement;
  readonly lifecycle: AdaptivePanelContentLifecycle;
  readonly position: () => void;
  readonly renderIcon: (element: HTMLElement, icon: string) => void;
  readonly layout: AdaptivePanelLayout;
  readonly durationMs: () => number;
  readonly pageDurationMs: () => number;
  readonly observeContent: (content: HTMLElement) => void;
  readonly refreshFeedback: () => void;
  readonly rootContent: HTMLElement;
  readonly close: (mode?: "animated" | "immediate") => void;
}

/** One retained root and at most one disposable subpage share a single sheet host. */
export class PhoneSheetPages implements PhoneSheetNavigation {
  readonly #options: PhoneSheetPagesOptions;
  readonly #root: DocumentFragment;
  readonly #rootKind: string;
  readonly #rootLabel: string;
  #page: PhoneSheetPage | undefined;
  readonly #localeUpdates: (() => void)[] = [];
  #contentCleanups: (() => void)[] = [];
  #unsubscribeLabel: (() => void) | undefined;
  #pending: PhoneSheetPage | undefined;
  #rootFocus: HTMLElement | undefined;
  #rootScroll = 0;
  #closed = false;
  #pageStops: (() => void)[] = [];
  #animatedChildren: HTMLElement[] = [];

  public constructor(options: PhoneSheetPagesOptions) {
    this.#options = options;
    options.lifecycle.registerLocaleUpdate?.(() =>
      this.#localeUpdates.forEach((update) => update()),
    );
    this.#root = menuDomWindow(options.surface.ownerDocument, "phone sheet pages").createFragment();
    this.#rootKind = options.surface.dataset.kind ?? "menu";
    this.#rootLabel =
      options.surface.getAttribute("aria-label") ??
      options.surface.querySelector(":scope > .inkbook-menu-surface-label")?.textContent ??
      "";
  }

  public get ownerDocument(): Document {
    return this.#options.surface.ownerDocument;
  }
  public push(page: PhoneSheetPage): void {
    if (this.#closed) {
      return;
    }
    const { presence, swipeState } = this.#options.surface.dataset;
    if (presence === "entering" || swipeState !== undefined) {
      this.#pending?.dispose?.();
      this.#pending = page;
      return;
    }
    const { scroll } = this.#options;
    const prepared = this.#prepareContent(page);
    this.#localeUpdates.splice(0, this.#localeUpdates.length, ...prepared.localeUpdates);
    this.#resetPageMotion();
    // Nested roots must unmount before the outer layout commit can detach their portals.
    this.#unsubscribeLabel?.();
    this.#unsubscribeLabel = undefined;
    this.#page?.dispose?.();
    this.#disposeContent();
    this.#contentCleanups = prepared.cleanups;
    this.#unsubscribeLabel = page.subscribeLabel?.(() =>
      this.#show(page.kind, page.readLabel?.() ?? page.label),
    );
    this.#options.layout.mutate(() => {
      if (this.#page === undefined) {
        const active = this.ownerDocument.activeElement;
        const HtmlElement = this.ownerDocument.defaultView?.HTMLElement ?? HTMLElement;
        this.#rootFocus =
          active instanceof HtmlElement && scroll.contains(active) ? active : undefined;
        this.#rootScroll = scroll.scrollTop;
        this.#root.append(...scroll.childNodes);
      }
      this.#page = page;
      scroll.replaceChildren();
      const body = scroll.createDiv({ cls: "inkbook-phone-sheet-page" });
      if (page.showBackButton !== false) {
        this.#createBack(body);
      }
      body.append(prepared.content);
      this.#show(page.kind, page.readLabel?.() ?? page.label);
    }, this.#options.durationMs());
    const body = scroll.querySelector<HTMLElement>(".inkbook-phone-sheet-page");
    if (body === null) {
      return;
    }
    // A disclosure can resize a long dialog without changing the visible sheet.
    this.#options.observeContent(page.kind === "dialog" ? scroll : body);
    this.#options.refreshFeedback();
    this.#options.position();
    this.#animatePage("forward");
    scroll.scrollTop = 0;
    this.#focus(body.querySelector<HTMLElement>("button, input, select, textarea, [tabindex]"));
  }

  public finishEntry(): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending !== undefined) {
      this.push(pending);
    }
  }

  public finishMotion(): void {
    this.#resetPageMotion();
  }

  public back(): boolean {
    if (this.#pending !== undefined) {
      this.#pending.dispose?.();
      this.#pending = undefined;
      return true;
    }
    if (this.#closed || this.#page === undefined) {
      return false;
    }
    const { scroll } = this.#options;
    this.#resetPageMotion();
    this.#unsubscribeLabel?.();
    this.#unsubscribeLabel = undefined;
    this.#page.dispose?.();
    this.#disposeContent();
    this.#localeUpdates.length = 0;
    this.#options.layout.mutate(() => {
      this.#page = undefined;
      scroll.replaceChildren(this.#root);
      const t = this.#options.localization?.t;
      this.#show(this.#rootKind, this.#localizedRootLabel(t));
    }, this.#options.durationMs());
    this.#options.observeContent(this.#options.rootContent);
    this.#options.refreshFeedback();
    this.#options.position();
    this.#animatePage("back");
    scroll.scrollTop = this.#rootScroll;
    const keyboardNavigation = this.#options.layer.dataset.inkbookKeyboardNavigation === "true";
    this.#focus(keyboardNavigation ? this.#rootFocus : undefined);
    return true;
  }

  public close(mode?: "animated" | "immediate"): void {
    this.#options.close(mode);
  }

  #localizedRootLabel(t: Localization["t"] | undefined): string {
    if (t === undefined || this.#rootKind === "dialog") {
      return this.#rootLabel;
    }
    switch (this.#rootKind) {
      case "style":
        return t("editor.action.style");
      case "background":
        return t("editor.action.background");
      default:
        return t("editor.ui.menu");
    }
  }

  public dispose(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#resetPageMotion();
    this.#pending?.dispose?.();
    this.#pending = undefined;
    this.#unsubscribeLabel?.();
    this.#unsubscribeLabel = undefined;
    this.#page?.dispose?.();
    this.#disposeContent();
    this.#page = undefined;
    this.#root.replaceChildren();
    this.#localeUpdates.length = 0;
  }

  #focus(target: HTMLElement | null | undefined): void {
    (target ?? this.#options.surface).focus({ preventScroll: true });
  }

  #disposeContent(): void {
    for (const cleanup of this.#contentCleanups) {
      cleanup();
    }
    this.#contentCleanups = [];
  }

  #prepareContent(page: PhoneSheetPage) {
    const cleanups: (() => void)[] = [];
    const localeUpdates: (() => void)[] = [];
    try {
      const content = page.createContent({
        ...this.#options.lifecycle,
        registerLocaleUpdate: (update) => localeUpdates.push(update),
        registerCleanup: (cleanup) => cleanups.push(cleanup),
      });
      return { content, cleanups, localeUpdates };
    } catch (error) {
      cleanups.forEach((cleanup) => cleanup());
      throw error;
    }
  }

  #createBack(body: HTMLElement): void {
    const header = body.createDiv({ cls: "inkbook-adaptive-panel-header" });
    const button = header.createEl("button", { cls: "inkbook-adaptive-panel-back" });
    button.type = "button";
    button.setAttribute(
      "aria-label",
      (this.#options.localization ?? createEnglishLocalization()).t("editor.ui.back-options"),
    );
    this.#options.renderIcon(
      button.createSpan({ cls: "inkbook-adaptive-panel-back-icon" }),
      "arrow-left",
    );
    const label = button.createSpan();
    const update = () => {
      const { t } = this.#options.localization ?? createEnglishLocalization();
      label.textContent = t("editor.ui.back");
      button.setAttribute("aria-label", t("editor.ui.back-options"));
    };
    update();
    this.#localeUpdates.push(update);
    button.addEventListener("click", () => this.back());
  }

  #show(kind: string, label: string): void {
    const { surface, layer } = this.#options;
    surface.dataset.kind = kind;
    layer.dataset.kind = kind;
    if (surface.hasAttribute("aria-labelledby")) {
      setMenuSurfaceLabel(surface, label);
    } else {
      surface.setAttribute("aria-label", label);
    }
  }

  #animatePage(direction: "forward" | "back"): void {
    const duration = this.#options.pageDurationMs();
    if (duration === 0) {
      return;
    }
    const { scroll, surface } = this.#options;
    const HtmlElement = this.ownerDocument.defaultView?.HTMLElement ?? HTMLElement;
    const children = [...scroll.children].filter((child) => child instanceof HtmlElement);
    if (children.length === 0) {
      return;
    }
    surface.dataset.pageTransition = direction;
    this.#animatedChildren = children;
    const offset = direction === "back" ? "-12px" : "12px";
    let completed = 0;
    for (const child of children) {
      this.#pageStops.push(
        playMenuMotion(
          child,
          { opacity: ["0", "1"], translate: [`${offset} 0`, "0 0"] },
          duration,
          () => {
            completed += 1;
            if (completed === children.length) {
              this.#resetPageMotion();
            }
          },
          "easeOut",
        ),
      );
    }
  }

  #resetPageMotion(): void {
    this.#pageStops.forEach((stop) => stop());
    this.#pageStops = [];
    for (const child of this.#animatedChildren) {
      child.style.removeProperty("opacity");
      child.style.removeProperty("translate");
    }
    this.#animatedChildren = [];
    delete this.#options.surface.dataset.pageTransition;
  }
}

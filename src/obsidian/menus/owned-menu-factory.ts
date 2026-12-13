import { type AdaptivePanelCloseMode, AdaptivePanelSession } from "./panels/adaptive-panel";
import { Component, type Keymap, Platform, setIcon } from "obsidian";
import { type Localization, createEnglishLocalization } from "../../domain/localization";
import type { MenuFactoryPort, MenuItemPort, MenuPort, MenuPosition } from "./menu-ports";
import { OwnedMenuItem, navigateOwnedMenu, renderOwnedMenuItems } from "./owned-menu-item";
import { animateWideMenuEntry, animateWideMenuExit } from "./feedback/wide-menu-motion";
import { configureMenuTooltips, isMenuNode, menuDomWindow, setMenuSurfaceLabel } from "./menu-dom";

import type { PhoneSheetHostPort } from "./panels/phone-sheet-host";
import type { PhoneSheetNavigation } from "./panels/panel-page";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";
import { bindElementLanguage } from "../../rendering/localization/element-language";
import { effectiveTransitionDuration } from "../runtime/effective-motion";
import { installMenuEscapeScope } from "./menu-escape-scope";
import { observeMenuMotionPreference } from "./feedback/menu-motion";
import { readMenuViewport } from "./panels/menu-viewport";
import { registerMenuFeedback } from "./feedback/menu-feedback";
import { registerMenuPointerDismissal } from "./menu-pointer-dismissal";

export interface OwnedMenuFactoryOptions {
  readonly localization?: Localization | undefined;
  readonly anchor: HTMLElement;
  readonly workScheduler: WorkScheduler;
  readonly createPhoneSheetHost?: () => PhoneSheetHostPort;
  readonly keymap?: Pick<Keymap, "popScope" | "pushScope">;
}

class OwnedMenu extends Component implements MenuPort {
  readonly #items: (OwnedMenuItem | null)[] = [];
  readonly #callbacks: (() => void)[] = [];
  readonly #options: OwnedMenuFactoryOptions;
  readonly #kind: "context" | "menu";
  #anchor: HTMLElement;
  #closed = false;
  #closing = false;
  #shown = false;
  #panel: AdaptivePanelSession | undefined;
  #surface: HTMLElement | undefined;
  #buttons: HTMLElement[] = [];
  #ownerWindow: Window | undefined;
  #entryStop: (() => void) | undefined;
  #exitStop: (() => void) | undefined;

  public constructor(options: OwnedMenuFactoryOptions, kind: "context" | "menu") {
    super();
    this.#options = options;
    this.#anchor = options.anchor;
    this.#kind = kind;
  }

  public addItem(configure: (item: MenuItemPort) => void): this {
    const item = new OwnedMenuItem();
    configure(item);
    this.#items.push(item);
    return this;
  }

  public addSeparator(): this {
    this.#items.push(null);
    return this;
  }
  public setParentElement(element: HTMLElement): this {
    this.#anchor = element;
    return this;
  }
  public getPhoneNavigation(): PhoneSheetNavigation | undefined {
    return this.#panel?.navigation;
  }

  public onHide(callback: () => void): void {
    this.#callbacks.push(callback);
  }

  public showAtPosition(position: MenuPosition, ownerDocument: Document): this {
    if (this.#closed || this.#shown) {
      return this;
    }
    if (this.#items.every((item) => item === null)) {
      this.#finish();
      return this;
    }
    const ownerWindow = ownerDocument.defaultView;
    if (ownerWindow === null) {
      return this;
    }
    this.#shown = true;
    this.load();
    this.registerDomEvent(ownerWindow, "pagehide", () => this.close("immediate"));
    if (Platform.isPhone) {
      this.#showPhone(ownerDocument, ownerWindow);
    } else {
      this.#showPopup(position, ownerDocument, ownerWindow);
    }
    return this;
  }

  public close(mode: AdaptivePanelCloseMode = "animated"): void {
    const wasClosing = this.#closing;
    this.#closing = true;
    if (this.#panel !== undefined) {
      this.#panel.close(mode);
      return;
    }
    if (
      mode !== "animated" ||
      this.#popupDuration() === 0 ||
      this.#surface === undefined ||
      this.#ownerWindow === undefined
    ) {
      this.#finish();
      return;
    }
    if (wasClosing || this.#closed) {
      return;
    }
    this.#surface.inert = true;
    this.#surface.setAttribute("aria-hidden", "true");
    this.#surface.dataset.state = "closing";
    const stopEntry = this.#entryStop;
    this.#entryStop = undefined;
    this.#exitStop = animateWideMenuExit(
      this.#surface,
      this.#ownerWindow,
      this.#popupDuration(),
      () => this.#finish(),
      stopEntry,
    );
  }

  public schedule(event: MouseEvent | PointerEvent): void {
    this.load();
    event.preventDefault();
    const document = event.view?.document ?? this.#anchor.ownerDocument;
    const ownerDocument = isMenuNode(document, event.target)
      ? (event.target.ownerDocument ?? document)
      : document;
    const ownerWindow = ownerDocument.defaultView;
    if (ownerWindow === null) {
      return;
    }
    const frame = this.#options.workScheduler.requestFrame(() => {
      this.showAtPosition({ x: event.clientX, y: event.clientY }, ownerDocument);
    });
    this.register(() => this.#options.workScheduler.cancelFrame(frame));
  }

  #createContent(ownerDocument: Document): HTMLElement {
    const content = menuDomWindow(ownerDocument, "owned menu").createDiv();
    content.className = "inkbook-owned-menu-content";
    this.register(bindElementLanguage(content, this.#options.localization));
    content.setAttribute("role", "menu");
    this.register(
      this.#options.localization?.subscribe(() =>
        setMenuSurfaceLabel(
          content,
          this.#options.localization!.t(
            this.#kind === "context" ? "editor.ui.context-menu" : "editor.ui.menu",
          ),
        ),
      ) ?? (() => undefined),
    );
    setMenuSurfaceLabel(
      content,
      (this.#options.localization ?? createEnglishLocalization()).t(
        this.#kind === "context" ? "editor.ui.context-menu" : "editor.ui.menu",
      ),
    );
    this.#buttons = renderOwnedMenuItems(content, this.#items, (item, event) => {
      if (this.#closing || this.#closed || !content.isConnected) {
        return;
      }
      this.#closing = !item.keepOpen;
      try {
        item.callback?.(event);
      } finally {
        if (!item.keepOpen) {
          this.close("handoff");
        }
      }
    });
    configureMenuTooltips(content);
    this.registerDomEvent(
      ownerDocument,
      "keydown",
      (event) => {
        if (event.defaultPrevented || this.#closing || this.#closed || !content.isConnected) {
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          this.close();
          return;
        }
        if (!navigateOwnedMenu(event, this.#buttons, (button) => button.click())) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    return content;
  }

  #showPhone(ownerDocument: Document, ownerWindow: Window): void {
    const content = this.#createContent(ownerDocument);
    const [initialFocus] = this.#buttons;
    const fragment = menuDomWindow(ownerDocument, "owned menu").createFragment();
    fragment.append(content);
    this.#panel = new AdaptivePanelSession({
      localization: this.#options.localization,
      readLabel: () =>
        (this.#options.localization ?? createEnglishLocalization()).t(
          this.#kind === "context" ? "editor.ui.context-menu" : "editor.ui.menu",
        ),
      workScheduler: this.#options.workScheduler,
      anchor: this.#anchor,
      dismissOnAnchorPointer: this.#kind === "context",
      canvasInputSurface: this.#anchor,
      createContent: () => fragment,
      ...(initialFocus === undefined ? {} : { initialFocus }),
      ...(this.#options.createPhoneSheetHost === undefined
        ? {}
        : { createPhoneSheetHost: this.#options.createPhoneSheetHost }),
      ...(this.#options.keymap === undefined ? {} : { keymap: this.#options.keymap }),
      kind: "menu",
      restoreFocus: this.#kind !== "context",
      label: (this.#options.localization ?? createEnglishLocalization()).t(
        this.#kind === "context" ? "editor.ui.context-menu" : "editor.ui.menu",
      ),
      onClosing: () => {
        this.#closing = true;
      },
      onClosed: () => this.#finish(),
      ownerDocument,
      ownerWindow,
      renderIcon: setIcon,
      ...(this.#kind === "context"
        ? {
            entryDurationMs: effectiveTransitionDuration(
              this.#anchor,
              ownerWindow,
              "nativeModalEnterExit",
            ),
          }
        : {}),
    });
  }

  #showPopup(position: MenuPosition, ownerDocument: Document, ownerWindow: Window): void {
    const surface = menuDomWindow(ownerDocument, "owned menu").createDiv();
    this.#surface = surface;
    surface.className = "inkbook-owned-menu";
    surface.dataset.mobile = String(Platform.isMobile);
    surface.tabIndex = -1;
    const content = this.#createContent(ownerDocument);
    surface.append(content);
    this.#ownerWindow = ownerWindow;
    const duration = effectiveTransitionDuration(this.#anchor, ownerWindow, "nativeModalEnterExit");
    ownerDocument.body.append(surface);
    this.register(() => surface.remove());
    this.register(registerMenuFeedback(surface, this.#anchor, ownerWindow));
    this.#entryStop = animateWideMenuEntry(surface, duration);
    this.#observeReducedMotion(ownerWindow);
    const viewport = readMenuViewport(ownerWindow);
    surface.style.setProperty("max-block-size", `${String(Math.max(0, viewport.height - 10))}px`);
    const width = surface.offsetWidth;
    const height = surface.offsetHeight;
    const right =
      position.width === undefined
        ? position.x + 2
        : position.x + (position.overlap === true ? 0 : position.width);
    const left =
      position.width === undefined
        ? position.x - 2
        : position.x + (position.overlap === true ? position.width : 0);
    const x =
      right + width <= viewport.left + viewport.width &&
      !(position.left === true && left - width >= viewport.left)
        ? right
        : Math.max(viewport.left, left - width);
    const y =
      (position.y + height > viewport.top + viewport.height
        ? Math.max(viewport.top, position.y - height)
        : position.y) + 2;
    const centeredX = Math.max(
      viewport.left,
      Math.min(
        position.x + ((position.width ?? 0) - width) / 2,
        viewport.left + viewport.width - width,
      ),
    );
    surface.style.setProperty(
      "inset-inline-start",
      `${String(position.centered === true ? centeredX : x)}px`,
    );
    surface.style.setProperty("inset-block-start", `${String(y)}px`);
    content.tabIndex = -1;
    content.focus({ preventScroll: true });
    this.register(installMenuEscapeScope(this.#options.keymap, () => this.close()));
    registerMenuPointerDismissal(this, ownerDocument, (event) =>
      this.#dismissFromPointer(event, surface),
    );
    this.registerDomEvent(
      ownerDocument,
      "keydown",
      (event) => {
        if (event.key !== "Escape" && event.key !== "Tab") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.close();
      },
      true,
    );
    this.registerDomEvent(ownerWindow, "resize", () => this.close());
    this.registerDomEvent(ownerWindow, "blur", () => this.close());
    this.registerDomEvent(
      ownerDocument,
      "scroll",
      (event) => {
        if (isMenuNode(ownerDocument, event.target) && surface.contains(event.target)) {
          return;
        }
        this.close();
      },
      true,
    );
  }

  #dismissFromPointer(event: PointerEvent, surface: HTMLElement): void {
    const { target } = event;
    if (!isMenuNode(surface.ownerDocument, target) || surface.contains(target)) {
      return;
    }
    const onAnchor = this.#anchor.contains(target);
    if (this.#kind === "menu" && onAnchor) {
      return;
    }
    const startsCanvasDrag =
      this.#kind === "context" &&
      onAnchor &&
      event.pointerType === "mouse" &&
      event.button === 2 &&
      event.buttons === 2;
    if (!startsCanvasDrag) {
      event.preventDefault();
      event.stopPropagation();
    }
    this.close();
  }

  #finish(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#closing = true;
    this.#entryStop?.();
    this.#exitStop?.();
    this.unload();
    this.#surface?.remove();
    for (const callback of this.#callbacks) {
      callback();
    }
  }

  #observeReducedMotion(ownerWindow: Window): void {
    this.register(
      observeMenuMotionPreference(this.#anchor, ownerWindow, () => {
        if (this.#closing) {
          if (this.#exitStop !== undefined) {
            this.#finish();
          }
          return;
        }
        this.#entryStop?.();
        this.#entryStop = undefined;
      }),
    );
  }

  #popupDuration(): number {
    if (this.#ownerWindow === undefined) {
      return 0;
    }
    return effectiveTransitionDuration(this.#anchor, this.#ownerWindow, "nativeModalEnterExit");
  }
}

export function createOwnedMenuFactory(options: OwnedMenuFactoryOptions): MenuFactoryPort {
  const events = new WeakMap<Event, OwnedMenu>();
  return {
    create: (kind = "menu") => new OwnedMenu(options, kind),
    forEvent: (event) => {
      const existing = events.get(event);
      if (existing !== undefined) {
        return existing;
      }
      const menu = new OwnedMenu(options, "context");
      events.set(event, menu);
      menu.schedule(event);
      return menu;
    },
  };
}

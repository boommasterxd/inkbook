import { configureSceneDocument, createSceneFrame } from "./scene-surface-document";
import type { SceneViewport } from "./types";

// Larger than the maximum vertical preload. Advance in whole CSS pixels only.
const WINDOW_STEP = 1024;
// Moving a viewBox on short documents costs frames during wheel zoom.
const MIN_WINDOW_COUNT = 3;

const themeProperties = [
  "--interactive-accent",
  "--text-normal",
  "--text-error",
  "--background-secondary",
  "--code-normal",
  "--code-function",
  "--code-punctuation",
  "--code-keyword",
  "--code-string",
  "--code-comment",
  "--code-tag",
  "--code-property",
  "--code-value",
  "--text-selection",
  "--text-faint",
  "--text-accent",
] as const;

interface SceneSurfaceOptions {
  readonly themeRoot?: HTMLElement;
  readonly onFailure?: () => void;
}

interface OwnZoomStyle {
  readonly before: string | null;
  after: string | null;
  writes: number;
  consistent: boolean;
}

/** Owns one decorative document outside the host document's style invalidation tree. */
export class SceneSurface {
  public readonly host: HTMLDivElement;
  public readonly drawingDocument: Document;
  readonly #frame: HTMLIFrameElement;
  readonly #frameStyle: HTMLStyleElement;
  readonly #documentStyle: HTMLStyleElement;
  readonly #onInvalidate: (themeChanged?: boolean) => void;
  readonly #onFailure: (() => void) | undefined;
  readonly #resizeObserver: ResizeObserver | undefined;
  readonly #themeObserver: MutationObserver | undefined;
  readonly #container: HTMLElement;
  readonly #load: () => void;
  readonly #tokens = new Map<string, string>();
  readonly #writtenTokens = new Map<string, string>();
  #editorTheme: { readonly document: Document; readonly written: Map<string, string> } | undefined;
  #layers: readonly SVGSVGElement[] = [];
  #foreground: readonly SVGElement[] = [];
  #foregroundRevealed = false;
  #foregroundHidden = false;
  #writtenForegroundHidden = false;
  #ownZoomStyle: OwnZoomStyle | undefined;
  #themeDirty = true;
  #released = false;
  #width = "0px";
  #height = "0px";
  #writtenWidth = "";
  #writtenHeight = "";
  #viewport: SceneViewport | undefined;
  #viewBox: string | undefined;
  #sizeDirty = true;
  #tokensDirty = true;
  #interactiveAttributes: { title: string | null; language: string | null } | undefined;

  public setInteractive(active: boolean): void {
    if (this.#released) {
      return;
    }
    this.#sizeDirty = true;
    if (active) {
      const entering = this.#interactiveAttributes === undefined;
      this.#interactiveAttributes ??= {
        title: this.#frame.getAttribute("title"),
        language: this.drawingDocument.documentElement.getAttribute("lang"),
      };
      this.#frame.setAttribute("title", "Text");
      const language = this.#frame.ownerDocument.documentElement.getAttribute("lang");
      if (language === null) {
        this.drawingDocument.documentElement.removeAttribute("lang");
      } else {
        this.drawingDocument.documentElement.setAttribute("lang", language);
      }
      if (entering) {
        if (this.#viewBox !== undefined) {
          this.writeSize(this.drawingDocument.body, undefined);
        }
        this.invalidateTheme();
      }
    } else {
      this.restoreInteractiveAttributes();
    }
    for (const node of [this.host, this.#frame]) {
      if (active) {
        node.removeAttribute("aria-hidden");
      } else {
        node.setAttribute("aria-hidden", "true");
      }
      node.style.pointerEvents = active ? "auto" : "none";
    }
    if (active) {
      this.#frame.removeAttribute("inert");
    } else {
      this.#frame.setAttribute("inert", "");
    }
    this.drawingDocument.body.style.overflow = active ? "" : "visible";
    this.#frame.tabIndex = active ? 0 : -1;
  }

  public constructor(
    container: HTMLElement,
    onInvalidate: (themeChanged?: boolean) => void,
    options: SceneSurfaceOptions = {},
  ) {
    this.#onInvalidate = onInvalidate;
    this.#container = container;
    this.#onFailure = options.onFailure;
    const { ownerDocument } = container;
    this.host = ownerDocument.createElement("div");
    this.host.setAttribute("class", "inkbook-scene");
    this.host.setAttribute("aria-hidden", "true");
    const { frame, style } = createSceneFrame(ownerDocument);
    this.#frame = frame;
    this.#frameStyle = style;
    this.host.attachShadow({ mode: "open" }).append(style, this.#frame);
    container.append(this.host);
    const drawingDocument = this.#frame.contentDocument;
    if (drawingDocument?.body === undefined || drawingDocument.body === null) {
      this.#frame.remove();
      this.#frameStyle.remove();
      this.host.remove();
      throw new Error("The scene surface requires an attached presentation document.");
    }
    this.drawingDocument = drawingDocument;
    this.#documentStyle = configureSceneDocument(this.drawingDocument);
    // The host can grow a frame before ResizeObserver refreshes the SVG height.
    // The iframe clips the scene. The previous body size must not clip live ink.
    this.drawingDocument.body.style.overflow = "visible";
    this.#load = () => this.handleLoad();
    this.#frame.addEventListener("load", this.#load);
    const ownerWindow = ownerDocument.defaultView;
    this.#resizeObserver = ownerWindow?.ResizeObserver
      ? new ownerWindow.ResizeObserver((entries) => this.resize(entries))
      : undefined;
    this.#resizeObserver?.observe(this.host);
    this.#themeObserver = ownerWindow?.MutationObserver
      ? new ownerWindow.MutationObserver((records) => this.observeTheme(records))
      : undefined;
    const targets = new Set([
      container,
      options.themeRoot ?? container,
      ownerDocument.body,
      ownerDocument.documentElement,
    ]);
    for (const target of targets) {
      if (target !== null) {
        this.#themeObserver?.observe(target, {
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ["class", "style"],
        });
      }
    }
    this.readInitialSize();
    this.write();
  }

  public attach(layers: readonly SVGSVGElement[], foreground: readonly SVGElement[]): void {
    if (this.#released) {
      return;
    }
    if (layers.some((layer) => layer.ownerDocument !== this.drawingDocument)) {
      throw new Error("Scene nodes must be created in the drawing document.");
    }
    this.#layers = layers;
    this.#foreground = foreground;
    this.writeForeground();
    this.drawingDocument.body.append(...layers);
  }

  /** Zoom height is a layout signal; only this owned write can bypass a theme read. */
  public setZoomBlockSize(blockSize: number): void {
    if (this.#released || !Number.isFinite(blockSize) || blockSize < 0) {
      return;
    }
    const value = `${String(blockSize)}px`;
    if (this.#container.style.blockSize === value) {
      return;
    }
    const before = this.#container.getAttribute("style");
    this.#container.style.blockSize = value;
    const after = this.#container.getAttribute("style");
    if (this.#themeObserver === undefined || before === after) {
      return;
    }
    const pending = this.#ownZoomStyle;
    this.#ownZoomStyle = {
      before: pending === undefined ? before : pending.before,
      after,
      writes: (pending?.writes ?? 0) + 1,
      consistent:
        (pending?.consistent ?? true) && (pending === undefined || pending.after === before),
    };
  }

  /** All host style reads precede the central frame's scene writes. */
  public read(): void {
    if (!this.#themeDirty || this.#released) {
      return;
    }
    this.#themeDirty = false;
    const style = this.host.ownerDocument.defaultView?.getComputedStyle(this.host);
    this.captureTheme(style);
  }

  public write(viewport = this.#viewport): void {
    if (this.#released) {
      return;
    }
    const { body } = this.drawingDocument;
    if (this.#sizeDirty || this.#viewport !== viewport) {
      this.#viewport = viewport;
      this.#sizeDirty = false;
      this.writeSize(body, this.#interactiveAttributes === undefined ? viewport : undefined);
    }
    if (this.#tokensDirty) {
      this.#tokensDirty = false;
      for (const [property, value] of this.#tokens) {
        if (this.#writtenTokens.get(property) === value) {
          continue;
        }
        body.style.setProperty(property, value);
        this.#writtenTokens.set(property, value);
      }
    }
    if (this.#editorTheme) {
      this.writeEditorTheme(this.#editorTheme);
    }
    this.writeForeground();
  }

  private writeSize(body: HTMLElement, viewport: SceneViewport | undefined): void {
    if (this.#writtenWidth !== this.#width) {
      body.style.setProperty("width", this.#width);
      this.#writtenWidth = this.#width;
    }
    const span = (Math.ceil((viewport?.height ?? 0) / WINDOW_STEP) + 3) * WINDOW_STEP;
    const width = Number.parseFloat(this.#width);
    // A non-integral physical shift would change antialiasing on a separately
    // composited live stroke. Keep the original origins at those device scales.
    const bounded =
      viewport !== undefined &&
      width > 0 &&
      Number.parseFloat(this.#height) > MIN_WINDOW_COUNT * span &&
      Number.isInteger(WINDOW_STEP * (this.host.ownerDocument.defaultView?.devicePixelRatio ?? 1));
    const height = bounded ? `${String(span)}px` : this.#height;
    if (this.#writtenHeight !== height) {
      body.style.setProperty("height", height);
      this.#writtenHeight = height;
    }
    const top = bounded ? Math.max(0, Math.floor(viewport.top / WINDOW_STEP) - 1) * WINDOW_STEP : 0;
    const viewBox = bounded ? `0 ${String(top)} ${String(width)} ${String(span)}` : undefined;
    if (this.#viewBox === viewBox) {
      return;
    }
    this.#viewBox = viewBox;
    // Keep the frame at full document size. Overflow protects already-mounted ink
    // even if native scrolling crosses a window boundary before the scene callback.
    body.style.top = top === 0 ? "" : `${String(top)}px`;
    for (const layer of this.#layers) {
      if (viewBox === undefined) {
        layer.removeAttribute("viewBox");
      } else {
        layer.setAttribute("viewBox", viewBox);
      }
    }
  }

  /** One native editing document receives the existing cached host-token relay. */
  public attachEditorTheme(document: Document): () => void {
    if (this.#released || this.#editorTheme) {
      throw new Error("A scene already owns its editing theme document.");
    }
    const target = { document, written: new Map<string, string>() };
    this.#editorTheme = target;
    this.writeEditorTheme(target);
    return () => {
      if (this.#editorTheme === target) {
        this.#editorTheme = undefined;
      }
    };
  }

  private writeEditorTheme(target: {
    readonly document: Document;
    readonly written: Map<string, string>;
  }): void {
    for (const [property, value] of this.#tokens) {
      if (target.written.get(property) === value) {
        continue;
      }
      target.document.body.style.setProperty(property, value);
      target.written.set(property, value);
    }
    const language = this.drawingDocument.documentElement.getAttribute("lang");
    const root = target.document.documentElement;
    if (root.getAttribute("lang") === language) {
      return;
    }
    if (language === null) {
      root.removeAttribute("lang");
    } else {
      root.setAttribute("lang", language);
    }
  }

  public invalidateTheme(): void {
    if (this.#released) {
      return;
    }
    this.#themeDirty = true;
    this.#onInvalidate(true);
  }

  public reveal(): void {
    if (this.#released) {
      return;
    }
    this.#foregroundRevealed = true;
    this.#foregroundHidden = false;
    this.write();
  }

  /** Preparation is an immediate boundary switch, never inherited by retained paths. */
  private writeForeground(): void {
    if (this.#foregroundHidden === this.#writtenForegroundHidden || this.#foreground.length === 0) {
      return;
    }
    const opacity = this.#foregroundHidden ? "0" : null;
    for (const group of this.#foreground) {
      // Removing the boundary override preserves live ink's own opacity attribute.
      if (opacity === null) {
        group.style.removeProperty("opacity");
      } else {
        group.style.setProperty("opacity", opacity);
      }
    }
    this.#writtenForegroundHidden = this.#foregroundHidden;
  }

  public release(): void {
    if (this.#released) {
      return;
    }
    this.restoreInteractiveAttributes();
    this.#released = true;
    this.#resizeObserver?.disconnect();
    this.#themeObserver?.disconnect();
    this.#ownZoomStyle = undefined;
    this.#editorTheme = undefined;
    this.#foreground = [];
    this.#frame.removeEventListener("load", this.#load);
    for (const layer of this.#layers) {
      layer.remove();
    }
    this.#layers = [];
    this.#documentStyle.remove();
    this.#frame.remove();
    this.#frameStyle.remove();
    this.host.remove();
  }

  private restoreInteractiveAttributes(): void {
    const previous = this.#interactiveAttributes;
    if (previous === undefined) {
      return;
    }
    if (previous.title === null) {
      this.#frame.removeAttribute("title");
    } else {
      this.#frame.setAttribute("title", previous.title);
    }
    if (previous.language === null) {
      this.drawingDocument.documentElement.removeAttribute("lang");
    } else {
      this.drawingDocument.documentElement.setAttribute("lang", previous.language);
    }
    this.#interactiveAttributes = undefined;
  }

  private resize(entries: readonly ResizeObserverEntry[]): void {
    if (this.#released) {
      return;
    }
    const entry = entries.find(({ target }) => target === this.host);
    if (entry === undefined) {
      return;
    }
    const width = `${String(entry.contentRect.width)}px`;
    const height = `${String(entry.contentRect.height)}px`;
    if (width === this.#width && height === this.#height) {
      return;
    }
    this.#height = height;
    if (
      width === this.#width &&
      this.#viewBox !== undefined &&
      entry.contentRect.height > MIN_WINDOW_COUNT * Number.parseFloat(this.#writtenHeight)
    ) {
      return;
    }
    this.#width = width;
    this.#sizeDirty = true;
    this.#onInvalidate();
  }

  private observeTheme(records: readonly MutationRecord[]): void {
    const pending = this.#ownZoomStyle;
    this.#ownZoomStyle = undefined;
    if (
      pending?.consistent === true &&
      records.length === pending.writes &&
      records[0]?.oldValue === pending.before &&
      this.#container.getAttribute("style") === pending.after &&
      records.every(
        (record) =>
          record.type === "attributes" &&
          record.target === this.#container &&
          record.attributeName === "style",
      )
    ) {
      return;
    }
    this.invalidateTheme();
  }

  private readInitialSize(): void {
    const style = this.host.ownerDocument.defaultView?.getComputedStyle(this.host);
    if (style === undefined) {
      return;
    }
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    if (Number.isFinite(width) && style.width.endsWith("px")) {
      this.#width = `${String(width)}px`;
    }
    if (Number.isFinite(height) && style.height.endsWith("px")) {
      this.#height = `${String(height)}px`;
    }
    this.captureTheme(style);
    this.#themeDirty = false;
  }

  private captureTheme(style: CSSStyleDeclaration | undefined): void {
    this.#tokensDirty = true;
    for (const property of themeProperties) {
      this.#tokens.set(property, style?.getPropertyValue(property).trim() ?? "");
    }
    this.#foregroundHidden =
      !this.#foregroundRevealed &&
      (this.#foregroundHidden ||
        style?.getPropertyValue("--inkbook-scene-foreground-visibility").trim() === "hidden");
  }

  private handleLoad(): void {
    if (this.#released) {
      return;
    }
    // The initial about:blank load keeps the attached SVG and cached document.
    if (this.#frame.contentDocument !== this.drawingDocument) {
      this.release();
      this.#onFailure?.();
      return;
    }
    this.invalidateTheme();
  }
}

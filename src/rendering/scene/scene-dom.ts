import { type BackgroundV1, PAGE_WIDTH, PORTABLE_PALETTE_V1 } from "../../domain/schema/public";
import type {
  DocumentScheme,
  MutableSceneInstrumentation,
  SceneInputHandlers,
  SceneRendererOptions,
  SceneViewport,
} from "./types";
import { type SceneToolCursorDom, createToolCursorDom } from "./tool-cursor";
import type { RenderBand } from "../../domain/commands/render-bands";
import { SCENE_SURFACE_STYLES } from "./scene-surface-styles";
import { SVG_NAMESPACE } from "./constants";
import { SceneImageResources } from "./content/image-resources";
import { SceneSurface } from "./scene-surface";
import { roundCanonical } from "../../domain/geometry/public";

type InputEventName = keyof SceneInputHandlers;
type SurfaceOptions = Pick<
  SceneRendererOptions,
  "surfaceThemeRoot" | "onSurfaceFailure" | "imageResource"
> & {
  readonly store?: SceneRendererOptions["store"];
  readonly instrumentation?: MutableSceneInstrumentation;
  readonly workScheduler?: SceneRendererOptions["workScheduler"];
};
type SceneDomOptions = Pick<
  SceneRendererOptions,
  "container" | "accessibleName" | "inputHandlers"
> &
  SurfaceOptions;

let nextBackgroundPatternId = 0;

export class SceneDom {
  public onSurfaceInvalidated: (themeChanged?: boolean) => void = () => undefined;
  public readonly backgroundEdgePath: SVGPathElement;
  public readonly backgroundPath: SVGPathElement;
  public readonly cameraGroup: SVGGElement;
  public readonly paperCamera: SVGGElement;
  public readonly feedbackCamera: SVGGElement;
  public readonly contentGroup: SVGGElement;
  public readonly highlightGroup: SVGGElement;
  public readonly imageGroup: SVGGElement;
  public readonly imageResources: SceneImageResources;
  public readonly inputSurface: HTMLDivElement;
  public readonly liveGroup: SVGGElement;
  public readonly liveStrokeGroup: SVGGElement;
  public livePath: SVGPathElement;
  public readonly motionGroup: SVGGElement;
  public readonly overlayPath: SVGPathElement;
  public readonly selectionTraceGroup: SVGGElement;
  public readonly selectionOverlayPath: SVGPathElement;
  public readonly lockedSelectionOverlayPath: SVGPathElement;
  public readonly selectionHandlePath: SVGPathElement;
  public readonly snapMarkerPath: SVGPathElement;
  public readonly ownerDocument: Document;
  public readonly pageSurface: SVGPathElement;
  public readonly svg: SVGSVGElement;
  public readonly toolCursor: SceneToolCursorDom;
  readonly #backgroundPattern: SVGPatternElement;
  readonly #backgroundPatternPath: SVGPathElement;
  readonly #backgroundPatternId: string;
  readonly #paper: SVGSVGElement;
  readonly #feedback: SVGSVGElement;
  #patternType: BackgroundV1["type"] = "none";
  #patternSpacing: number | undefined;
  #patternOriginX: number | undefined;
  #livePathBand: RenderBand = "content";
  #liveStrokeBand: RenderBand = "content";
  readonly #listeners: (() => void)[] = [];
  readonly #surface: SceneSurface;
  #editingDocument: Document | undefined;

  public static create(options: SceneDomOptions): SceneDom {
    return new SceneDom(
      options.container,
      options.accessibleName ?? "Inkbook canvas",
      options.inputHandlers ?? {},
      options,
    );
  }

  public constructor(
    container: HTMLElement,
    accessibleName: string,
    handlers: SceneInputHandlers,
    options: SurfaceOptions = {},
  ) {
    this.#surface = this.createSurface(container, options);
    this.ownerDocument = this.#surface.drawingDocument;
    this.#paper = this.createSceneSvg("inkbook-scene-paper");
    this.svg = this.createSceneSvg("inkbook-scene");
    this.#feedback = this.createSceneSvg("inkbook-scene-feedback");
    this.toolCursor = createToolCursorDom(container.ownerDocument);
    this.cameraGroup = this.createSvg("g");
    this.paperCamera = this.createSvg("g");
    this.feedbackCamera = this.createSvg("g");
    this.pageSurface = this.createSvg("path");
    this.backgroundPath = this.createSvg("path");
    this.backgroundEdgePath = this.createSvg("path");
    this.#backgroundPattern = this.createSvg("pattern");
    this.#backgroundPatternPath = this.createSvg("path");
    nextBackgroundPatternId += 1;
    this.#backgroundPatternId = `inkbook-background-pattern-${String(nextBackgroundPatternId)}`;
    this.highlightGroup = this.createSvg("g");
    this.imageGroup = this.createSvg("g");
    this.contentGroup = this.createSvg("g");
    this.motionGroup = this.createSvg("g");
    this.liveGroup = this.createSvg("g");
    this.livePath = this.createSvg("path");
    this.liveStrokeGroup = this.createSvg("g");
    const overlayGroup = this.createSvg("g");
    this.overlayPath = this.createSvg("path");
    this.selectionTraceGroup = this.createSvg("g");
    this.selectionOverlayPath = this.createSvg("path");
    this.lockedSelectionOverlayPath = this.createSvg("path");
    this.selectionHandlePath = this.createSvg("path");
    this.snapMarkerPath = this.createSvg("path");
    const themeStyle = this.createSvg("style");
    this.inputSurface = container.ownerDocument.createElement("div");
    this.pageSurface.setAttribute("class", "inkbook-theme-page");
    this.pageSurface.setAttribute("fill", PORTABLE_PALETTE_V1.light.page);
    this.backgroundPath.setAttribute("fill", "none");
    this.backgroundPath.setAttribute("pointer-events", "none");
    this.backgroundEdgePath.setAttribute("class", "inkbook-theme-guide");
    this.backgroundEdgePath.setAttribute("fill", "none");
    this.backgroundEdgePath.setAttribute("pointer-events", "none");
    this.#backgroundPattern.setAttribute("id", this.#backgroundPatternId);
    this.#backgroundPattern.setAttribute("patternUnits", "userSpaceOnUse");
    this.#backgroundPatternPath.setAttribute("class", "inkbook-theme-guide");
    this.#backgroundPatternPath.setAttribute("fill", "none");
    this.#backgroundPatternPath.setAttribute("stroke", PORTABLE_PALETTE_V1.light.guide);
    this.#backgroundPattern.append(this.#backgroundPatternPath);
    this.configureBandGroups();
    this.motionGroup.setAttribute("aria-hidden", "true");
    this.motionGroup.setAttribute("class", "inkbook-scene-motion inkbook-scene-foreground");
    this.motionGroup.setAttribute("pointer-events", "none");
    this.liveGroup.setAttribute("class", "inkbook-scene-foreground");
    this.liveGroup.setAttribute("pointer-events", "none");
    this.liveStrokeGroup.setAttribute("class", "inkbook-scene-foreground inkbook-live-stroke");
    this.liveStrokeGroup.setAttribute("pointer-events", "none");
    overlayGroup.setAttribute("pointer-events", "none");
    overlayGroup.setAttribute("class", "inkbook-scene-overlays inkbook-scene-foreground");
    this.livePath.setAttribute("pointer-events", "none");
    this.configureSelectionOverlays();
    themeStyle.textContent = SCENE_SURFACE_STYLES;

    // A live highlighter belongs beneath ink. Its updates should dirty only
    // the paper and image/highlight bands, never the committed handwriting.
    this.paperCamera.append(
      this.pageSurface,
      this.backgroundPath,
      this.backgroundEdgePath,
      this.imageGroup,
      this.highlightGroup,
    );
    this.cameraGroup.append(this.contentGroup);
    // Keep changing paths out of the committed SVG's paint invalidation.
    // The groups above the live stroke move with it to preserve paint order.
    this.feedbackCamera.append(
      this.liveGroup,
      this.liveStrokeGroup,
      this.motionGroup,
      this.selectionTraceGroup,
    );
    this.liveGroup.append(this.livePath);
    this.appendSelectionOverlays(overlayGroup);
    const defs = this.createSvg("defs");
    this.imageResources = new SceneImageResources(defs, options.imageResource ?? (() => undefined));
    defs.append(this.#backgroundPattern);
    this.#paper.append(this.paperCamera, defs);
    this.svg.append(themeStyle, this.cameraGroup);
    this.#feedback.append(this.feedbackCamera, overlayGroup);

    this.configureInputSurface(accessibleName);

    this.attachHandlers(handlers);
    this.attachSurface(overlayGroup);
    container.append(this.inputSurface);
    this.setPageHeight(1);
  }

  private createSceneSvg(className: string): SVGSVGElement {
    const root = this.createSvg("svg");
    root.setAttribute("aria-hidden", "true");
    root.setAttribute("class", className);
    root.setAttribute("preserveAspectRatio", "none");
    root.setAttribute("height", "100%");
    root.setAttribute("width", "100%");
    root.setAttribute("pointer-events", "none");
    return root;
  }

  public readSurface(): void {
    this.#surface.read();
  }

  public memoryUsage(): number {
    return this.imageResources.memoryUsage();
  }

  private configureBandGroups(): void {
    for (const [group, name] of [
      [this.imageGroup, "images"],
      [this.highlightGroup, "highlights"],
      [this.contentGroup, "content"],
    ] as const) {
      group.setAttribute("pointer-events", "none");
      group.setAttribute("class", `inkbook-scene-${name} inkbook-scene-foreground`);
    }
  }

  public setTextEditing(active: boolean): void {
    this.#surface.setInteractive(active);
    if (active) {
      this.svg.setAttribute("data-inkbook-text-editing", "");
    } else {
      this.svg.removeAttribute("data-inkbook-text-editing");
    }
    this.inputSurface.style.pointerEvents = active ? "none" : "";
    this.inputSurface.tabIndex = active ? -1 : 0;
    if (active) {
      this.inputSurface.setAttribute("inert", "");
    } else {
      this.inputSurface.removeAttribute("inert");
    }
    if (active) {
      this.svg.removeAttribute("aria-hidden");
    } else {
      this.svg.setAttribute("aria-hidden", "true");
    }
  }

  private attachSurface(overlayGroup: SVGGElement): void {
    this.#surface.attach(
      [this.#paper, this.svg, this.#feedback],
      [
        this.imageGroup,
        this.highlightGroup,
        this.contentGroup,
        this.motionGroup,
        this.liveGroup,
        this.liveStrokeGroup,
        this.selectionTraceGroup,
        overlayGroup,
      ],
    );
  }

  public setZoomBlockSize(blockSize: number): void {
    this.#surface.setZoomBlockSize(blockSize);
  }

  public writeSurface(viewport?: SceneViewport): void {
    this.#surface.write(viewport);
  }

  public invalidateSurfaceTheme(): void {
    this.#surface.invalidateTheme();
  }

  public revealSurface(): void {
    this.#surface.reveal();
  }

  public replaceLivePath(): void {
    this.livePath = this.createSvg("path");
    this.livePath.setAttribute("pointer-events", "none");
    this.liveGroup.append(this.livePath);
  }

  public group(band: RenderBand): SVGGElement {
    if (band === "image") {
      return this.imageGroup;
    }
    return band === "highlight" ? this.highlightGroup : this.contentGroup;
  }

  /**
   * Places an imperative preview group without changing the persisted band DOM.
   * The group remains separate from committed elements so shared band ordering
   * reconciliation cannot accidentally treat a live preview as committed ink.
   */
  public placeLiveGroup(kind: "path" | "stroke", band: RenderBand): void {
    const currentBand = kind === "path" ? this.#livePathBand : this.#liveStrokeBand;
    if (currentBand === band) {
      return;
    }
    const group = kind === "path" ? this.liveGroup : this.liveStrokeGroup;
    if (band === "highlight" || band === "image") {
      this.group(band).append(group);
    } else if (kind === "path" && this.#liveStrokeBand === "content") {
      this.feedbackCamera.insertBefore(group, this.liveStrokeGroup);
    } else {
      this.feedbackCamera.insertBefore(group, this.motionGroup);
    }
    if (kind === "path") {
      this.#livePathBand = band;
    } else {
      this.#liveStrokeBand = band;
    }
  }

  public setPageHeight(height: number): void {
    this.pageSurface.setAttribute(
      "d",
      `M 0 0 L ${PAGE_WIDTH} 0 L ${PAGE_WIDTH} ${height} L 0 ${height} Z`,
    );
  }

  public setScheme(scheme: DocumentScheme): void {
    const palette = PORTABLE_PALETTE_V1[scheme];
    const properties = {
      "--inkbook-guide": palette.guide,
      "--inkbook-page": palette.page,
      "--inkbook-text": palette.text,
    };
    for (const [property, value] of Object.entries(properties)) {
      this.#paper.style.setProperty(property, value);
      this.svg.style.setProperty(property, value);
      this.#feedback.style.setProperty(property, value);
      this.toolCursor.surface.style.setProperty(property, value);
      this.#editingDocument?.body.style.setProperty(property, value);
    }
    this.#paper.style.colorScheme = scheme;
    this.svg.style.colorScheme = scheme;
    this.#feedback.style.colorScheme = scheme;
    if (this.#editingDocument) {
      this.#editingDocument.body.style.colorScheme = scheme;
    }
  }

  public attachTextDocument(document: Document): () => void {
    const releaseTheme = this.#surface.attachEditorTheme(document);
    this.#editingDocument = document;
    for (const property of ["--inkbook-guide", "--inkbook-page", "--inkbook-text"]) {
      document.body.style.setProperty(property, this.svg.style.getPropertyValue(property));
    }
    document.body.style.colorScheme = this.svg.style.colorScheme;
    return () => {
      releaseTheme();
      if (this.#editingDocument === document) {
        this.#editingDocument = undefined;
      }
    };
  }

  public setBackgroundPaint(
    background: BackgroundV1,
    paint: "none" | "pattern",
    patternX: number,
    patternY: number,
    zoom: number,
  ): void {
    if (paint === "none" || background.type === "none") {
      this.backgroundPath.setAttribute("fill", "none");
      this.#backgroundPatternPath.setAttribute("d", "");
      this.#patternType = "none";
      return;
    }
    const strokeWidth = background.type === "dots" ? 2 : 1;
    const inset = roundCanonical(strokeWidth / (2 * zoom));
    const originX = roundCanonical(background.type === "lines" ? patternX : patternX - inset);
    if (this.#patternOriginX !== originX) {
      this.#backgroundPattern.setAttribute("x", String(originX));
      this.#patternOriginX = originX;
    }
    this.#backgroundPattern.setAttribute("y", String(roundCanonical(patternY - inset)));
    this.#backgroundPatternPath.setAttribute("d", patternPath(background, inset));
    const width = String(roundCanonical(strokeWidth / zoom));
    this.#backgroundPatternPath.setAttribute("stroke-width", width);
    this.backgroundEdgePath.setAttribute("stroke-width", width);
    if (this.#patternType !== background.type || this.#patternSpacing !== background.spacing) {
      this.setPatternStyle(background);
    }
  }

  private setPatternStyle(background: Exclude<BackgroundV1, { type: "none" }>): void {
    const spacing = String(background.spacing);
    const cap = background.type === "dots" ? "round" : "butt";
    this.#backgroundPattern.setAttribute("width", spacing);
    this.#backgroundPattern.setAttribute("height", spacing);
    this.#backgroundPatternPath.setAttribute("stroke-linecap", cap);
    this.backgroundEdgePath.setAttribute("stroke-linecap", cap);
    if (background.type === "dots") {
      this.backgroundEdgePath.setAttribute("stroke-dasharray", `0 ${spacing}`);
    } else {
      this.backgroundEdgePath.removeAttribute("stroke-dasharray");
    }
    this.backgroundPath.setAttribute("fill", `url(#${this.#backgroundPatternId})`);
    this.#patternType = background.type;
    this.#patternSpacing = background.spacing;
  }

  public release(): void {
    this.imageResources.release();
    this.releaseInputSurface();
    this.#surface.release();
  }

  private releaseInputSurface(): void {
    this.inputSurface.setAttribute("inert", "");
    this.inputSurface.tabIndex = -1;
    for (const remove of this.#listeners) {
      remove();
    }
    this.#listeners.length = 0;
    this.inputSurface.remove();
  }

  private createSurface(container: HTMLElement, options: SurfaceOptions): SceneSurface {
    const onFailure = options.onSurfaceFailure;
    return new SceneSurface(container, (themeChanged) => this.onSurfaceInvalidated(themeChanged), {
      ...(options.surfaceThemeRoot === undefined ? {} : { themeRoot: options.surfaceThemeRoot }),
      onFailure: () => {
        this.releaseInputSurface();
        onFailure?.();
      },
    });
  }

  private configureSelectionOverlays(): void {
    this.overlayPath.setAttribute("class", "inkbook-selection-area-preview");
    this.overlayPath.setAttribute("fill-rule", "evenodd");
    this.selectionTraceGroup.setAttribute(
      "class",
      "inkbook-selection-traces inkbook-scene-foreground",
    );
    this.selectionTraceGroup.setAttribute("pointer-events", "none");
    this.selectionOverlayPath.setAttribute("class", "inkbook-selection-overlay");
    this.selectionOverlayPath.setAttribute("data-selection-fill", "accent");
    this.lockedSelectionOverlayPath.setAttribute("class", "inkbook-locked-selection-overlay");
    this.selectionHandlePath.setAttribute("class", "inkbook-selection-handles");
    this.snapMarkerPath.setAttribute("class", "inkbook-snap-guide");
    this.snapMarkerPath.setAttribute("pointer-events", "none");
  }

  private appendSelectionOverlays(group: SVGGElement): void {
    group.append(
      this.overlayPath,
      this.selectionOverlayPath,
      this.selectionHandlePath,
      this.snapMarkerPath,
      this.lockedSelectionOverlayPath,
    );
  }

  private createSvg<K extends keyof SVGElementTagNameMap>(name: K): SVGElementTagNameMap[K] {
    return this.ownerDocument.createElementNS(SVG_NAMESPACE, name);
  }

  private configureInputSurface(accessibleName: string): void {
    const label = this.inputSurface.ownerDocument.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    );
    const labelId = `${this.#backgroundPatternId}-input-label`;
    label.setAttribute("id", labelId);
    label.setAttribute("hidden", "");
    label.textContent = accessibleName;
    this.inputSurface.append(label);
    this.inputSurface.tabIndex = 0;
    this.inputSurface.setAttribute("class", "inkbook-canvas-input");
    // Obsidian turns aria-label into a hover tooltip, even on the canvas.
    this.inputSurface.setAttribute("aria-labelledby", labelId);
    this.inputSurface.setAttribute("role", "application");
  }

  private attachHandlers(handlers: SceneInputHandlers): void {
    this.attachHandler("contextmenu", handlers.contextmenu);
    this.attachHandler("keydown", handlers.keydown);
    this.attachHandler("pointercancel", handlers.pointercancel);
    this.attachHandler("pointerdown", handlers.pointerdown);
    this.attachHandler("pointermove", handlers.pointermove);
    this.attachHandler("pointerup", handlers.pointerup);
    this.attachHandler("wheel", handlers.wheel);
  }

  private attachHandler<Name extends InputEventName>(
    name: Name,
    listener: ((event: HTMLElementEventMap[Name]) => void) | undefined,
  ): void {
    if (listener !== undefined) {
      this.inputSurface.addEventListener(name, listener);
      this.#listeners.push(() => this.inputSurface.removeEventListener(name, listener));
    }
  }
}

function patternPath(background: Exclude<BackgroundV1, { type: "none" }>, inset: number): string {
  const spacing = String(background.spacing);
  const offset = String(inset);
  if (background.type === "dots") {
    return `M ${offset} ${offset} L ${offset} ${offset}`;
  }
  if (background.type === "lines") {
    return `M 0 ${offset} H ${spacing}`;
  }
  return `M 0 ${offset} H ${spacing} M ${offset} 0 V ${spacing}`;
}

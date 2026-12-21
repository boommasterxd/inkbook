import {
  type ColorSchemeBroadcaster,
  type InkbookColorScheme,
  applyColorScheme,
} from "../../theme/color-scheme";
import {
  LAYOUT_TRANSITION_CLASS,
  PresentationScrollRangeReserve,
} from "./transition-scroll-stability";
import type {
  PresentationAttachment,
  PresentationAttachmentInput,
  PresentationRemovalRange,
  PresentationRemovalSpacing,
  PresentationSessionPort,
} from "./presentation-port";
import { PresentationEntrance, type PresentationEntranceState } from "./presentation-entrance";
import {
  PresentationScrollLifecycle,
  ScrollbarLeaseRegistry,
  browserScrollMetrics,
  createBrowserScrollDocumentPort,
  resolveScrollOwner,
} from "../../scrolling";
import type { InkbookLockedPreviewDescriptor } from "../preview/locked-preview";
import { PresentationExit } from "./presentation-exit";
import type { PreviewContentIdentity } from "../preview/safe-preview-svg";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { isHtmlElement } from "../embed-dom";
import { registerFocusNavigation } from "../../runtime/focus-navigation";
import { updateLockedEmbedShellRadius } from "./locked-embed-shell";

const LEASES_BY_DOCUMENT = new WeakMap<Document, ScrollbarLeaseRegistry<HTMLElement>>();

type PresentationMeasurement =
  | {
      readonly availableWidth: number;
      readonly contentWidth: number;
      readonly requiresSettledRead: boolean;
    }
  | undefined;

export interface PresentationPreviewLifecycle {
  readonly releaseHiddenSurface?: () => void;
  readonly contentIdentity?: PreviewContentIdentity;
  readonly getMountedIdentity?: () => PreviewContentIdentity | undefined;
  readonly element: HTMLElement;
  readonly entranceState?: PresentationEntranceState;
  readonly refresh?: () => void;
  readonly setColorScheme?: (scheme: InkbookColorScheme) => void;
  readonly ensureReady?: () => Promise<void>;
  readonly setBackgroundWait?: (wait: (() => Promise<void> | undefined) | undefined) => void;
  readonly dispose?: () => void;
  readonly requestHostMeasure?: () => void;
  readonly removeMarkdown?: (
    range: PresentationRemovalRange,
    expectedSource: string,
    mutate: () => void,
  ) => boolean;
  readonly measureRemovalSpacing?: (range: PresentationRemovalRange) => PresentationRemovalSpacing;
  readonly setDescriptor?: (descriptor: InkbookLockedPreviewDescriptor) => void;
  readonly setAspectRatio?: (aspectRatio: number) => void;
  readonly setSource?: (source: string) => Promise<PreviewContentIdentity | undefined>;
}

type MutablePresentationAttachment = Omit<PresentationAttachment, "embedReference"> & {
  embedReference: PresentationAttachment["embedReference"];
};

function leasesFor(document: Document): ScrollbarLeaseRegistry<HTMLElement> {
  const current = LEASES_BY_DOCUMENT.get(document);
  if (current !== undefined) {
    return current;
  }
  const leases = new ScrollbarLeaseRegistry<HTMLElement>({
    add: (element, className) => element.classList.add(className),
    remove: (element, className) => element.classList.remove(className),
  });
  LEASES_BY_DOCUMENT.set(document, leases);
  return leases;
}

function resolvePresentationScrollOwner(root: HTMLElement): HTMLElement | null {
  const owner = resolveScrollOwner(
    root,
    createBrowserScrollDocumentPort(root.ownerDocument),
    browserScrollMetrics,
  );
  return isHtmlElement(owner) ? owner : null;
}

export class PresentationController {
  readonly #attachment: MutablePresentationAttachment;
  readonly #sessions: PresentationSessionPort;
  readonly #exit: PresentationExit;
  readonly #entrance: PresentationEntrance | undefined;
  #disposeScheme: (() => void) | undefined;
  #disposeFocusNavigation: (() => void) | undefined;
  #frame: number | undefined;
  #activationPending = false;
  #lockedMenu: { close(): void; dispose(): void } | undefined;
  #appliedScheme: InkbookColorScheme | undefined;
  #measured = false;
  #appliedWidth: PresentationMeasurement;
  #measurementFrame: number | undefined;
  #observedSize: ResizeObserverEntry | undefined;
  #mounted = false;
  #observer: ResizeObserver | undefined;
  #hostMeasureDeferred = false;
  readonly #owningWindow: Window;
  readonly #workScheduler: WorkScheduler;
  readonly #previewLifecycle: PresentationPreviewLifecycle | undefined;
  readonly #scroll: PresentationScrollLifecycle<HTMLElement, PresentationMeasurement>;
  readonly #scrollRangeReserve: PresentationScrollRangeReserve;
  readonly #transitionObserver: MutationObserver | undefined;

  constructor(
    attachment: PresentationAttachmentInput,
    sessions: PresentationSessionPort,
    scheme: ColorSchemeBroadcaster,
    previewLifecycle: PresentationPreviewLifecycle | undefined,
    workScheduler: WorkScheduler,
  ) {
    this.#sessions = sessions;
    const { ownerDocument } = attachment.root;
    const owningWindow = ownerDocument.defaultView;
    if (owningWindow === null) {
      throw new Error("The Inkbook presentation has no owning window.");
    }
    this.#owningWindow = owningWindow;
    this.#workScheduler = workScheduler;
    this.#previewLifecycle = previewLifecycle;
    this.#exit = new PresentationExit(
      attachment.root,
      owningWindow,
      this.#workScheduler,
      () => this.#sessions.getMotionPreference?.() ?? "system",
      previewLifecycle?.measureRemovalSpacing,
      previewLifecycle?.removeMarkdown,
    );
    this.#entrance = this.#createEntrance(attachment.root, previewLifecycle);
    let lifecycle: PresentationScrollLifecycle<HTMLElement, PresentationMeasurement> | undefined;
    this.#scrollRangeReserve = new PresentationScrollRangeReserve(() => lifecycle?.owner ?? null);
    const initialIdentity = previewLifecycle?.contentIdentity;
    const resolvedAttachment: MutablePresentationAttachment = {
      ...attachment,
      ...this.#initialPresentationOptions(previewLifecycle),
      ...(previewLifecycle === undefined
        ? {}
        : {
            preview: previewLifecycle.element,
            ...(previewLifecycle.setAspectRatio === undefined
              ? {}
              : { setPreviewAspectRatio: previewLifecycle.setAspectRatio }),
            ...(previewLifecycle.setSource === undefined
              ? {}
              : {
                  setPreviewSource: async (source: string) => {
                    await previewLifecycle.setSource?.(source);
                  },
                }),
          }),
      removal: this.#exit,
      scrollRangeReserve: this.#scrollRangeReserve,
      scrollOwner: () => lifecycle?.owner ?? null,
    };
    if (initialIdentity !== undefined) {
      Object.defineProperty(resolvedAttachment, "previewContentIdentity", {
        enumerable: true,
        get: () => previewLifecycle?.getMountedIdentity?.() ?? initialIdentity,
      });
    }
    this.#attachment = resolvedAttachment;
    this.#scroll = lifecycle = new PresentationScrollLifecycle<
      HTMLElement,
      PresentationMeasurement
    >({
      leases: leasesFor(ownerDocument),
      measurement: {
        apply: (measurement) => this.#applyMeasurement(measurement),
        read: (owner) => readPresentationMeasurement(attachment.root, owner, owningWindow),
      },
      resolveOwner: () => resolvePresentationScrollOwner(attachment.root),
      scheduler: {
        cancel: (handle) => this.#workScheduler.cancelFrame(handle),
        request: (callback) => this.#workScheduler.requestFrame(callback),
      },
    });
    this.#disposeScheme = scheme.subscribe((nextScheme) => {
      const previousScheme = this.#appliedScheme;
      if (previousScheme === nextScheme) {
        return;
      }
      this.#appliedScheme = nextScheme;
      applyColorScheme(attachment.root, nextScheme);
      this.#previewLifecycle?.setColorScheme?.(nextScheme);
      if (previousScheme !== undefined) {
        this.#previewLifecycle?.refresh?.();
      }
    });
    this.#transitionObserver = this.#createTransitionObserver(attachment.root, owningWindow);
  }

  #createTransitionObserver(
    root: HTMLElement,
    owningWindow: Window & { readonly MutationObserver?: typeof MutationObserver },
  ): MutationObserver | undefined {
    const constructor = owningWindow.MutationObserver;
    if (constructor === undefined) {
      return undefined;
    }
    const observer = new constructor(() => this.#flushDeferredHostMeasure());
    observer.observe(root, {
      attributeFilter: ["class"],
      attributes: true,
    });
    return observer;
  }

  #initialPresentationOptions(preview: PresentationPreviewLifecycle | undefined) {
    return {
      ...(preview?.releaseHiddenSurface === undefined
        ? {}
        : { releasePreview: preview.releaseHiddenSurface }),
      ...(preview?.ensureReady === undefined ? {} : { ensurePreviewReady: preview.ensureReady }),
      ...(preview?.setBackgroundWait === undefined
        ? {}
        : { setPreviewBackgroundWait: preview.setBackgroundWait }),
      ...(preview?.refresh === undefined ? {} : { refreshPreview: preview.refresh }),
      ...(this.#entrance === undefined
        ? {}
        : { whenPresented: this.#entrance.ready, initialEntrance: this.#entrance }),
    };
  }

  #createEntrance(root: HTMLElement, preview: PresentationPreviewLifecycle | undefined) {
    root.dataset.inkbookMotion = this.#sessions.getMotionPreference?.() ?? "system";
    if (preview === undefined) {
      return undefined;
    }
    return new PresentationEntrance({
      workScheduler: this.#workScheduler,
      root,
      preview: preview.element,
      ownerWindow: this.#owningWindow,
      motion: () => this.#sessions.getMotionPreference?.() ?? "system",
      onPresented: () => this.#activateWhenReady(),
      ...(preview.entranceState === undefined ? {} : { state: preview.entranceState }),
    });
  }

  mount(): void {
    if (this.#mounted) {
      return;
    }
    this.#mounted = true;
    this.#disposeFocusNavigation = registerFocusNavigation(this.#attachment.root);
    this.#entrance?.prepare();
    this.#owningWindow.addEventListener("resize", this.#handleOwningWindowResize, {
      passive: true,
    });
    this.#sessions.mount(this.#attachment);
    this.#lockedMenu = this.#sessions.mountLockedMenu?.(this.#attachment, () => this.activate());
    const owningWindow = this.#attachment.root.ownerDocument.defaultView;
    if (owningWindow === null) {
      return;
    }
    this.#frame = this.#workScheduler.requestFrame(() => {
      this.#frame = undefined;
      this.#previewLifecycle?.refresh?.();
      if (!this.#mounted || !this.#scroll.mount()) {
        return;
      }
      this.#observer = new owningWindow.ResizeObserver(([entry]) => {
        this.#requestHostMeasure();
        this.#scroll.transferAfterLayoutChange();
        this.#scheduleSettledMeasurement(entry);
      });
      this.#observer.observe(this.#attachment.root);
    });
  }

  activate(): void {
    if (!this.#mounted) {
      return;
    }
    this.#lockedMenu?.close();
    if (!this.#measured || this.#entrance?.pending === true) {
      this.#activationPending = true;
      return;
    }
    this.#sessions.activate(this.#attachment);
  }

  updatePreview(descriptor: InkbookLockedPreviewDescriptor): void {
    this.#previewLifecycle?.setDescriptor?.(descriptor);
  }

  updateLivePreviewRange(from: number, to: number): boolean {
    const reference = this.#attachment.embedReference;
    if (reference.kind !== "live-preview") {
      return false;
    }
    this.#attachment.embedReference = { ...reference, from, to };
    return true;
  }

  public get scrollOwner(): HTMLElement | null {
    return this.#scroll.owner;
  }

  #applyMeasurement(measurement: PresentationMeasurement): void {
    if (measurement === undefined) {
      // The hidden scrollport has no client edge yet. Let the widget regain
      // its natural width so its existing ResizeObserver can see it reappear.
      this.#attachment.root.style.removeProperty("--inkbook-owner-inline-limit");
      this.#appliedWidth = undefined;
      this.#measured = false;
      return;
    }
    const { root } = this.#attachment;
    if (this.#appliedWidth?.availableWidth !== measurement.availableWidth) {
      root.style.setProperty(
        "--inkbook-owner-inline-limit",
        `${String(measurement.availableWidth)}px`,
      );
    }
    if (this.#appliedWidth?.contentWidth !== measurement.contentWidth) {
      root.style.setProperty("--inkbook-container-width", `${String(measurement.contentWidth)}px`);
      updateLockedEmbedShellRadius(root, measurement.contentWidth);
    }
    this.#appliedWidth = measurement;
    if (measurement.requiresSettledRead) {
      this.#measured = false;
      this.#scheduleSettledMeasurement();
      return;
    }
    if (measurement.contentWidth <= 0) {
      return;
    }
    this.#measured = true;
    this.#entrance?.measure();
    this.#activateWhenReady();
  }

  #activateWhenReady(): void {
    if (this.#mounted && this.#measured && !this.#entrance?.pending && this.#activationPending) {
      this.#activationPending = false;
      this.#sessions.activate(this.#attachment);
    }
  }

  #scheduleSettledMeasurement(entry?: ResizeObserverEntry): void {
    if (!this.#mounted) {
      return;
    }
    this.#observedSize = entry;
    if (this.#measurementFrame !== undefined) {
      return;
    }
    this.#measurementFrame = this.#workScheduler.requestFrame(() => {
      this.#measurementFrame = undefined;
      const observed = this.#observedSize;
      this.#observedSize = undefined;
      const { owner } = this.#scroll;
      if (owner === null || !this.#mounted) {
        return;
      }
      this.#applyMeasurement(
        readPresentationMeasurement(this.#attachment.root, owner, this.#owningWindow, observed),
      );
    });
  }

  readonly #handleOwningWindowResize = (): void => {
    if (!this.#mounted) {
      return;
    }
    this.#requestHostMeasure();
    this.#scroll.transferAfterLayoutChange();
    this.#scheduleSettledMeasurement();
  };

  #requestHostMeasure(): void {
    if (
      this.#transitionObserver !== undefined &&
      this.#attachment.root.classList.contains(LAYOUT_TRANSITION_CLASS)
    ) {
      this.#hostMeasureDeferred = true;
      return;
    }
    this.#previewLifecycle?.requestHostMeasure?.();
  }

  #flushDeferredHostMeasure(): void {
    if (
      !this.#hostMeasureDeferred ||
      this.#attachment.root.classList.contains(LAYOUT_TRANSITION_CLASS)
    ) {
      return;
    }
    this.#hostMeasureDeferred = false;
    this.#previewLifecycle?.requestHostMeasure?.();
  }

  dispose(): void {
    this.#lockedMenu?.dispose();
    this.#lockedMenu = undefined;
    this.#previewLifecycle?.dispose?.();
    this.#disposeFocusNavigation?.();
    this.#disposeFocusNavigation = undefined;
    this.#entrance?.dispose();
    this.#exit.dispose();
    this.#disposeScheme?.();
    this.#disposeScheme = undefined;
    if (this.#mounted) {
      this.#mounted = false;
      this.#owningWindow.removeEventListener("resize", this.#handleOwningWindowResize);
      this.#activationPending = false;
      this.#measured = false;
      const owningWindow = this.#attachment.root.ownerDocument.defaultView;
      if (this.#frame !== undefined && owningWindow !== null) {
        this.#workScheduler.cancelFrame(this.#frame);
      }
      if (this.#measurementFrame !== undefined && owningWindow !== null) {
        this.#workScheduler.cancelFrame(this.#measurementFrame);
      }
      this.#frame = undefined;
      this.#measurementFrame = undefined;
      this.#observedSize = undefined;
      this.#appliedWidth = undefined;
      this.#observer?.disconnect();
      this.#observer = undefined;
      this.#hostMeasureDeferred = false;
      this.#scrollRangeReserve.dispose();
      this.#scroll.unload();
      this.#sessions.detach(this.#attachment);
    }
    this.#transitionObserver?.disconnect();
  }
}

function readPresentationMeasurement(
  root: HTMLElement,
  owner: HTMLElement,
  owningWindow: Window,
  observed?: ResizeObserverEntry,
): PresentationMeasurement {
  const ownerWidth = owner.clientWidth;
  if (ownerWidth === 0) {
    return undefined;
  }
  const rootRect = root.getBoundingClientRect();
  const ownerRect = owner.getBoundingClientRect();
  const rootLeft = finiteLayoutValue(rootRect.left);
  const ownerClientRight = finiteLayoutValue(ownerRect.left) + owner.clientLeft + ownerWidth;
  const availableWidth = Math.max(0, ownerClientRight - rootLeft);
  const requiresSettledRead = rootRect.width > availableWidth + 0.5;
  // A height-only zoom already supplies both widths. Verify the current border
  // box before using the observer's content width, and always recheck the owner.
  const width =
    observed?.target === root &&
    observed.borderBoxSize?.[0]?.inlineSize === rootRect.width &&
    observed.contentBoxSize?.[0]?.inlineSize === observed.contentRect.width
      ? observed.contentRect.width
      : readContentBoxWidth(root, owningWindow, rootRect.width);
  const contentWidth = Math.max(0, Math.min(width, availableWidth));
  return { availableWidth, contentWidth, requiresSettledRead };
}

function readContentBoxWidth(element: HTMLElement, owningWindow: Window, width: number): number {
  const style = owningWindow.getComputedStyle(element);
  return (
    width -
    cssPixels(style.borderLeftWidth) -
    cssPixels(style.borderRightWidth) -
    cssPixels(style.paddingLeft) -
    cssPixels(style.paddingRight)
  );
}

function cssPixels(value: string | undefined): number {
  const parsed = Number.parseFloat(value ?? "0");
  return Number.isFinite(parsed) ? parsed : 0;
}

function finiteLayoutValue(value: number | undefined): number {
  return Number.isFinite(value) ? (value ?? 0) : 0;
}

import { AnimatePresence, LayoutGroup, MotionConfig, motion, useIsPresent } from "motion/react";
import {
  ExistingSettingsMotion,
  NO_SETTINGS_TRANSITION,
  type SettingsMotionBoundary,
  guardCanceledSettingsAnimations,
  restoreSettingsMotionBoundaries,
  settingsLayoutTransition,
  settingsMotionBoundaries,
} from "../settings-motion-boundary";
import { type ForwardedRef, type ReactNode, forwardRef, useCallback } from "react";
import {
  type MotionPreference,
  getTransitionDuration,
  isReducedMotion,
} from "../../../rendering/motion/transitions";
import { type Root, createRoot } from "react-dom/client";

import { createPortal } from "react-dom";
import { flushSync } from "react-dom";
import { menuDomWindow } from "../../menus/menu-dom";

interface ShortcutContent {
  readonly key: string;
  readonly nodes: readonly Node[];
}

const BOUNDARY_SELECTOR =
  ".inkbook-shortcut-section, .setting-item, .setting-item-info, .setting-item-control, .inkbook-shortcut-recorder, .inkbook-shortcut-status";
const VISIBLE = { opacity: 1 };
const HIDDEN = { opacity: 0 };
const SHORTCUT_TRANSITION = settingsLayoutTransition(
  getTransitionDuration("toolActiveState") / 1000,
);

const Content = forwardRef(function Content(
  { content }: { content: ShortcutContent },
  ref: ForwardedRef<HTMLSpanElement>,
) {
  const present = useIsPresent();
  const { nodes } = content;
  const mountContent = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node !== null) {
        node.replaceChildren(...nodes);
      }
      if (typeof ref === "function") {
        ref(node);
      } else if (ref !== null) {
        ref.current = node;
      }
    },
    [nodes, ref],
  );
  return (
    <motion.span
      animate={VISIBLE}
      aria-hidden={present ? undefined : true}
      className="inkbook-shortcut-transition-content"
      exit={HIDDEN}
      initial={HIDDEN}
      inert={!present}
      layout="position"
      ref={mountContent}
    />
  );
});

/** Projects native recorder surfaces and their following settings without replacing DOM or focus. */
export class ShortcutRecordingMotion {
  readonly #container: HTMLElement;
  readonly #readMotion: () => MotionPreference;
  readonly #contents = new Map<HTMLElement, ShortcutContent>();
  readonly #query: MediaQueryList | undefined;
  #root: Root | undefined;
  #host: HTMLElement | undefined;
  #boundaries: SettingsMotionBoundary[] = [];

  public constructor(root: HTMLElement, readMotion: () => MotionPreference) {
    this.#container = root;
    this.#readMotion = readMotion;
    this.#query = root.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
    this.#query?.addEventListener("change", this.#finishReduced);
  }

  public replace(element: HTMLElement, render: (content: HTMLElement) => void): void {
    this.#ensureRoot();
    if (!this.#contents.has(element)) {
      this.#contents.set(element, this.#content(element, [...element.childNodes]));
      this.#render();
    }
    const content = menuDomWindow(element.ownerDocument, "shortcut content").createSpan();
    render(content);
    this.#contents.set(element, this.#content(element, [...content.childNodes]));
    this.#render();
  }

  public finish(): void {
    guardCanceledSettingsAnimations(this.#container);
    this.#root?.unmount();
    for (const [element, content] of this.#contents) {
      element.replaceChildren(...content.nodes);
    }
    this.#host?.remove();
    restoreSettingsMotionBoundaries(this.#boundaries);
    this.#root = undefined;
    this.#host = undefined;
    this.#boundaries = [];
    this.#contents.clear();
  }

  public dispose(): void {
    this.finish();
    this.#query?.removeEventListener("change", this.#finishReduced);
  }

  public finishReduced(): void {
    this.#finishReduced();
  }

  #ensureRoot(): void {
    if (this.#root !== undefined) {
      return;
    }
    this.#boundaries = settingsMotionBoundaries(this.#container, BOUNDARY_SELECTOR);
    this.#host = this.#container.createDiv();
    this.#host.hidden = true;
    this.#root = createRoot(this.#host);
    this.#render();
  }

  #content(element: HTMLElement, nodes: readonly Node[]): ShortcutContent {
    const error = element.classList.contains("is-error");
    return {
      key: `${nodes.map((node) => node.textContent).join("")}:${String(error)}`,
      nodes,
    };
  }

  #render(): void {
    const reduced = isReducedMotion(this.#readMotion(), this.#query?.matches);
    const transition = reduced ? NO_SETTINGS_TRANSITION : SHORTCUT_TRANSITION;
    guardCanceledSettingsAnimations(this.#container);
    flushSync(() => {
      this.#root?.render(
        <MotionConfig reducedMotion={reduced ? "always" : "never"} transition={transition}>
          <LayoutGroup>
            {this.#boundaries.map((boundary) => this.#renderBoundary(boundary))}
          </LayoutGroup>
        </MotionConfig>,
      );
    });
    guardCanceledSettingsAnimations(this.#container);
  }

  #renderBoundary(boundary: SettingsMotionBoundary): ReactNode {
    const { element, children, key } = boundary;
    const content = this.#contents.get(element);
    return (
      <ExistingSettingsMotion
        element={element}
        key={key}
        layout={
          element.matches(".setting-item-info, .setting-item-control, .inkbook-shortcut-section")
            ? "position"
            : true
        }
      >
        {children.map((child) => this.#renderBoundary(child))}
        {content === undefined
          ? null
          : createPortal(
              <motion.span className="inkbook-shortcut-transition" layout="size">
                <AnimatePresence initial={false} mode="popLayout" root={element.ownerDocument.head}>
                  <Content content={content} key={content.key} />
                </AnimatePresence>
              </motion.span>,
              element,
            )}
      </ExistingSettingsMotion>
    );
  }

  readonly #finishReduced = (): void => {
    if (isReducedMotion(this.#readMotion(), this.#query?.matches)) {
      this.finish();
    }
  };
}

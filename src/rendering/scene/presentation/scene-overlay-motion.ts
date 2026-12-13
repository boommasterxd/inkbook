import type { OverlayMotion } from "./scene-motion-types";
import type { SceneDom } from "../scene-dom";
import { TRANSITION_DURATIONS } from "../../motion/transitions";
import { mix } from "motion";
import { standardMotionProgress } from "./motion-interpolation";
import { writeMotionStyle } from "./motion-visual";

/** Updates selection outlines immediately and owns their optional exit fade. */
export class SceneOverlayMotion {
  #selectionMotion: OverlayMotion | undefined;
  #lastSelectionFrameTime: number | undefined;
  #selectionHandleMotion: OverlayMotion | undefined;

  public constructor(private readonly dom: SceneDom) {}

  public get pending(): boolean {
    return this.#selectionMotion !== undefined || this.#selectionHandleMotion !== undefined;
  }

  public applySelectionPath(
    path: string | null,
    handlePath: string | null,
    fill: "accent" | "none",
    reduced: boolean,
  ): void {
    const node = this.dom.selectionOverlayPath;
    if (node.getAttribute("data-selection-fill") !== fill) {
      node.setAttribute("data-selection-fill", fill);
    }
    this.#selectionMotion = this.setOverlay(node, path, this.#selectionMotion, reduced);
    this.#selectionHandleMotion = this.setOverlay(
      this.dom.selectionHandlePath,
      handlePath,
      this.#selectionHandleMotion,
      reduced,
    );
  }
  public writeSelectionFeedback(frameTime: number): void {
    if (this.#selectionMotion === undefined && this.#selectionHandleMotion === undefined) {
      return;
    }
    const effectiveTime =
      this.#lastSelectionFrameTime === undefined
        ? frameTime
        : Math.max(frameTime, this.#lastSelectionFrameTime);
    this.#lastSelectionFrameTime = effectiveTime;
    this.#selectionMotion = this.writeOverlay(
      this.dom.selectionOverlayPath,
      this.#selectionMotion,
      effectiveTime,
    );
    this.#selectionHandleMotion = this.writeOverlay(
      this.dom.selectionHandlePath,
      this.#selectionHandleMotion,
      effectiveTime,
    );
    if (this.#selectionMotion === undefined && this.#selectionHandleMotion === undefined) {
      this.#lastSelectionFrameTime = undefined;
    }
  }
  public finish(): void {
    this.#lastSelectionFrameTime = undefined;
    this.finishOverlay(this.dom.selectionOverlayPath, this.#selectionMotion);
    this.finishOverlay(this.dom.selectionHandlePath, this.#selectionHandleMotion);
    this.#selectionMotion = undefined;
    this.#selectionHandleMotion = undefined;
  }
  private setOverlay(
    node: SVGPathElement,
    path: string | null,
    current: OverlayMotion | undefined,
    reduced: boolean,
  ): OverlayMotion | undefined {
    const next = path ?? "";
    const previous = node.getAttribute("d") ?? "";
    // Selection geometry is essential feedback, even when optional scene work is deferred.
    if (next !== "") {
      if (next !== previous) {
        node.setAttribute("d", next);
      }
      writeMotionStyle(node, 1, 1);
      return undefined;
    }
    if (next === previous) {
      return current;
    }
    if (reduced) {
      this.clearOverlay(node);
      writeMotionStyle(node, 1, 1);
      return undefined;
    }
    if (current !== undefined) {
      return current;
    }
    writeMotionStyle(node, 1, 1);
    return { startTime: undefined };
  }

  private writeOverlay(
    node: SVGPathElement,
    motion: OverlayMotion | undefined,
    frameTime: number,
  ): OverlayMotion | undefined {
    if (motion === undefined) {
      return undefined;
    }
    motion.startTime ??= frameTime;
    const raw = Math.min(1, (frameTime - motion.startTime) / TRANSITION_DURATIONS.fallback);
    const progress = standardMotionProgress(raw);
    const visible = mix(1, 0, progress);
    writeMotionStyle(node, visible, 1);
    if (raw < 1) {
      return motion;
    }
    this.clearOverlay(node);
    writeMotionStyle(node, 1, 1);
    return undefined;
  }

  private clearOverlay(node: SVGPathElement): void {
    node.setAttribute("d", "");
  }

  private finishOverlay(node: SVGPathElement, motion: OverlayMotion | undefined): void {
    if (motion !== undefined) {
      this.clearOverlay(node);
    }
    writeMotionStyle(node, 1, 1);
  }
}

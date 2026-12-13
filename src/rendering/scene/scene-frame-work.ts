import type { SceneCamera, SceneViewport } from "./types";
import { type SceneFrameWorkResult, completeSceneFrame } from "./scene-frame-completion";
import type { InkElementV1 } from "../../domain/schema/public";
import type { PreviewTransform } from "./reconciliation/scene-visibility-reconciler";
import type { SceneBackgroundController } from "./scene-background-controller";
import type { SceneCommitCoordinator } from "./scene-commit-coordinator";
import type { SceneContentRenderer } from "./content-renderer";
import type { SceneContentScheduler } from "./scene-content-scheduler";
import type { SceneElementPreviews } from "./presentation/scene-element-previews";
import type { SceneFrameScheduler } from "./scene-frame-scheduler";
import type { SceneFrameWriter } from "./scene-frame-writer";
import type { SceneImageCropController } from "./scene-image-crop";
import type { SceneLiveStrokeRenderer } from "./content/live-stroke-renderer";
import type { SceneMotionController } from "./presentation/scene-motion-controller";
import type { ScenePreviewCommitController } from "./presentation/preview-commit-handoff";
import type { SceneResourcePolicy } from "./scene-resource-policy";
import type { SceneTextController } from "./scene-text-controller";
import type { SceneTransformPreviewController } from "./presentation/transform-preview-controller";
import type { SceneVisibilityCoordinator } from "./scene-visibility-coordinator";
import type { WorkScheduler } from "../../domain/scheduling/work-scheduler";

interface SceneFrameWorkPorts {
  readonly backgroundPending: () => boolean;
  readonly content: SceneContentRenderer;
  readonly contentScheduler: SceneContentScheduler;
  readonly elements: SceneElementPreviews;
  readonly motion: SceneMotionController;
  readonly scheduler: WorkScheduler;
  readonly queryPending?: () => boolean;
  readonly writeBackground: (deadline: number, allowAtomic: boolean) => boolean;
}

export function createSceneFrameRendering(
  background: SceneBackgroundController,
  writer: SceneFrameWriter,
  [content, contentScheduler, elements, motion]: readonly [
    SceneContentRenderer,
    SceneContentScheduler,
    SceneElementPreviews,
    SceneMotionController,
  ],
  scheduler: WorkScheduler,
  read: () => readonly [SceneViewport | undefined, SceneCamera, SceneVisibilityCoordinator],
  output: Omit<
    SceneFrameRenderingPorts,
    "writer" | "workQueue" | "content" | "elements" | "motion" | "scheduler"
  >,
): SceneFrameRendering {
  const workQueue = new SceneFrameWork({
    backgroundPending: () => background.dirty && read()[0] !== undefined,
    queryPending: () => read()[2].hasPendingQuery,
    content,
    contentScheduler,
    elements,
    motion,
    scheduler,
    writeBackground: (deadline, allowAtomic) => {
      const [viewport, camera] = read();
      return viewport !== undefined && background.write(writer, camera.zoom, deadline, allowAtomic);
    },
  });
  return new SceneFrameRendering({
    ...output,
    writer,
    workQueue,
    content,
    elements,
    motion,
    scheduler,
  });
}

/** Gives an admitted scene one bounded late unit and rotates competing queues. */
export class SceneFrameWork {
  #preferDeferred = false;
  #nextDeferredLane = 0;

  public constructor(private readonly ports: SceneFrameWorkPorts) {}

  public complete(
    work: SceneFrameWorkResult,
    commits: SceneCommitCoordinator,
    frames: SceneFrameScheduler,
  ): void {
    const pendingPreview = work.pendingPreview || this.ports.elements.pending;
    completeSceneFrame(
      pendingPreview === work.pendingPreview ? work : { ...work, pendingPreview },
      {
        query: this.ports.queryPending?.() === true,
        motion: this.ports.motion.pending,
        exits: this.ports.content.hasPendingExitCleanup,
      },
      commits,
      frames,
    );
  }

  public write(
    frameTime: number,
    deadline: number,
    transforms: ReadonlyMap<string, PreviewTransform>,
    elements: ReadonlyMap<string, InkElementV1>,
  ): SceneFrameWorkResult {
    if (this.ports.scheduler.now() >= deadline) {
      return this.writeLate(frameTime, deadline, transforms, elements);
    }
    return this.writeActive(frameTime, deadline, transforms, elements);
  }

  private writeActive(
    frameTime: number,
    deadline: number,
    transforms: ReadonlyMap<string, PreviewTransform>,
    elements: ReadonlyMap<string, InkElementV1>,
  ): SceneFrameWorkResult {
    const { content, contentScheduler, motion, scheduler } = this.ports;
    const preview = this.ports.elements;
    const now = () => scheduler.now();
    const deferredFirst = this.#preferDeferred;
    let pendingPreview = preview.pending;
    let pendingMotion = motion.pending;
    let backgroundDeferred = this.ports.backgroundPending();
    const backgroundOnly =
      backgroundDeferred &&
      !pendingPreview &&
      !pendingMotion &&
      !content.hasPendingWork &&
      this.ports.queryPending?.() !== true &&
      !content.pendingElementFades;
    let earlierWork = false;
    if (deferredFirst) {
      earlierWork = pendingPreview || pendingMotion || backgroundDeferred;
      pendingPreview = preview.write(deadline, now);
      pendingMotion = motion.write(frameTime, deadline, now);
      backgroundDeferred = this.ports.writeBackground(deadline, backgroundOnly);
    }
    const fadePending = content.pendingElementFades;
    const pendingFades = now() < deadline ? content.flushElementFades(deadline, now) : fadePending;
    earlierWork ||= fadePending;
    const contentAdmitted = now() < deadline;
    if (!contentAdmitted && !earlierWork) {
      return this.writeLate(frameTime, deadline, transforms, elements);
    }
    const pendingVisibility = contentAdmitted
      ? contentScheduler.write(deadline, transforms, elements)
      : content.hasPendingWork;
    this.#preferDeferred = pendingVisibility && !deferredFirst;
    if (!deferredFirst) {
      pendingPreview = preview.write(deadline, now);
      pendingMotion = motion.write(frameTime, deadline, now);
      // The sole pending operation may commit atomically even if bookkeeping spent the slice.
      backgroundDeferred = this.ports.writeBackground(deadline, backgroundOnly);
    }
    return {
      backgroundDeferred,
      pendingFades: pendingFades || content.pendingElementFades,
      pendingMotion,
      pendingPreview,
      pendingVisibility,
      waitingForPaths: content.waitingForPaths,
    };
  }

  private writeLate(
    frameTime: number,
    deadline: number,
    transforms: ReadonlyMap<string, PreviewTransform>,
    elements: ReadonlyMap<string, InkElementV1>,
  ): SceneFrameWorkResult {
    const { content, contentScheduler } = this.ports;
    const contentPending = content.hasPendingWork;
    const deferredPending = this.hasDeferredWork();
    let pendingVisibility = contentPending;
    if (deferredPending && (!contentPending || this.#preferDeferred)) {
      this.writeOneDeferred(frameTime, deadline);
    } else if (contentPending) {
      pendingVisibility = contentScheduler.write(deadline, transforms, elements, true);
    }
    if (contentPending && deferredPending) {
      this.#preferDeferred = !this.#preferDeferred;
    } else {
      this.#preferDeferred = false;
    }
    if (this.ports.backgroundPending()) {
      this.ports.writeBackground(deadline, false);
    }
    return {
      backgroundDeferred: this.ports.backgroundPending(),
      pendingFades: content.pendingElementFades,
      pendingMotion: this.ports.motion.pending,
      pendingPreview: this.ports.elements.pending,
      pendingVisibility,
      waitingForPaths: content.waitingForPaths,
    };
  }

  private hasDeferredWork(): boolean {
    return (
      this.ports.elements.pending ||
      this.ports.content.pendingElementFades ||
      this.ports.motion.pending ||
      this.ports.backgroundPending()
    );
  }

  private writeOneDeferred(frameTime: number, deadline: number): void {
    const { content, elements, motion, scheduler } = this.ports;
    const now = () => scheduler.now();
    for (let offset = 0; offset < 4; offset += 1) {
      const lane = (this.#nextDeferredLane + offset) % 4;
      if (lane === 0 && elements.pending) {
        elements.write(deadline, now, true);
      } else if (lane === 1 && content.pendingElementFades) {
        content.flushElementFades(deadline, now);
      } else if (lane === 2 && motion.pending) {
        motion.write(frameTime, deadline, now, true);
      } else if (
        lane === 3 &&
        this.ports.backgroundPending() &&
        this.ports.queryPending?.() !== true
      ) {
        // A validated background DOM write is indivisible once this lane is admitted.
        this.ports.writeBackground(deadline, true);
      } else {
        continue;
      }
      this.#nextDeferredLane = (lane + 1) % 4;
      return;
    }
  }
}

interface SceneFrameRenderingPorts {
  readonly writer: SceneFrameWriter;
  readonly visibility: SceneVisibilityCoordinator;
  readonly previewCommits: ScenePreviewCommitController;
  readonly transforms: SceneTransformPreviewController;
  readonly text: SceneTextController;
  readonly elements: SceneElementPreviews;
  readonly motion: SceneMotionController;
  readonly content: SceneContentRenderer;
  readonly workQueue: SceneFrameWork;
  readonly liveStroke: SceneLiveStrokeRenderer;
  readonly crop: SceneImageCropController;
  readonly commits: SceneCommitCoordinator;
  readonly frames: SceneFrameScheduler;
  readonly scheduler: WorkScheduler;
  readonly resources: SceneResourcePolicy;
  readonly flushPointerFeedback: (deadline: number) => void;
}

/** Publishes one admitted frame and completes its mounted feedback and commit work. */
export class SceneFrameRendering {
  public constructor(private readonly ports: SceneFrameRenderingPorts) {}

  public write(
    startedAt: number,
    deadline: number,
    viewport: SceneViewport | undefined,
    camera: SceneCamera,
  ): void {
    const {
      writer,
      visibility,
      previewCommits,
      transforms,
      text,
      elements,
      motion,
      content,
      workQueue,
      liveStroke,
      crop,
      commits,
      frames,
      scheduler,
      resources,
    } = this.ports;
    writer.readToolCursor();
    visibility.releaseCommittedPreview(previewCommits);
    visibility.prepare(viewport, camera, deadline);
    transforms.refreshContext();
    this.ports.flushPointerFeedback(deadline);
    text.updateViewport(viewport, camera);
    const previewTransforms = elements.previewTransforms(transforms.values);
    visibility.releaseLostPreviews(previewTransforms, () => elements.values);
    motion.writeSelectionFeedback(startedAt);
    const hadRunCommit = content.hasRunCommitOwnership;
    let work = workQueue.write(startedAt, deadline, previewTransforms, elements.values);
    if (hadRunCommit && !content.hasRunCommitOwnership) {
      // The next admitted frame rechecks the existing deferred-exit dependency.
      work = { ...work, pendingVisibility: true };
    }
    visibility.finishMountedFrame(liveStroke, writer.livePathCommits, motion, startedAt);
    writer.writeSelection(elements, motion);
    crop.flush();
    workQueue.complete(work, commits, frames);
    if (scheduler.now() < deadline) {
      resources.notifyUsageChanged();
    }
  }
}

import {
  type Bounds,
  boundsFromPoints,
  expandBounds,
  unionBounds,
} from "../../domain/geometry/primitives";
import {
  CenterlineCommands,
  type StrokeCenter,
  type StrokePathGeometry,
  buildCenterline,
  smoothStrokeCenters,
  strokeCenterAt,
} from "../../domain/geometry/stroke-path";
import {
  type LivePressureWindowPreparation,
  completeLivePressureWindow,
  tryPrepareLivePressureWindow,
} from "../../domain/geometry/pressure/pressure-window";
import {
  type PressureOutlinePiece,
  visitPreparedPressureOutline,
} from "../../domain/geometry/pressure/pressure-outline";
import {
  type PressureWindow,
  preparePressureWindows,
  pressureOutlinePieceMemoryUsage,
  pressureWindowMemoryUsage,
  serializePressureCapsules,
  serializePressureWindows,
} from "../../domain/geometry/pressure/pressure-path-serialization";
import {
  STROKE_SIMPLIFICATION_WINDOW,
  StrokeWindowCache,
  simplifyStrokeCenters,
} from "../../domain/geometry/stroke-simplification";
import { LivePressureTail } from "./live-pressure-tail";
import type { StrokeStyleV1 } from "../../domain/schema/public";

export const LIVE_STROKE_WINDOW = STROKE_SIMPLIFICATION_WINDOW;
export const MAX_LIVE_TAIL_SAMPLES = 2 * LIVE_STROKE_WINDOW + 3;

interface StableWindow {
  readonly centers: StrokeCenter[];
  readonly bounds: Bounds;
  readonly path: string;
}

/** Owns fixed-window simplification and immutable contour pieces; no raw prefix is rebuilt. */
export class LiveStrokeGeometry {
  // The builder finalizes as soon as both windows are stable. At most one
  // complete window can precede the moving tip between finalizations.
  private stable: StableWindow | undefined;
  private readonly smoothed: StrokeCenter[] = [];
  private readonly simplification = new StrokeWindowCache();
  private smoothedStart = -1;
  private pendingPiecesPath = "";
  private previousCenters: StrokeCenter[] = [];
  private readonly pendingPieces: PressureOutlinePiece[] = [];
  private maximumPendingPieces = 0;
  private readonly committedWindows: PressureWindow[] = [];
  private readonly centerlinePaths: string[] = [];
  private readonly lineCommands: CenterlineCommands | undefined;
  private tail: StrokePathGeometry | undefined;
  private tailCenters: readonly StrokeCenter[] = [];
  private completedWindows: readonly PressureWindow[] | undefined;
  private deferredGeometryPreparation = false;
  private commitWindows: LivePressureWindowPreparation[] | undefined;
  private pendingPieceBounds: Bounds | undefined;
  private lastPiecesBounds: Bounds | undefined;
  private readonly pressureTail: LivePressureTail | undefined;
  public finalizedBounds: Readonly<Bounds> | undefined;
  public previewBounds: Readonly<Bounds> | undefined;

  constructor(
    private readonly style: StrokeStyleV1,
    private readonly paintWidth: number = style.width,
  ) {
    if (style.pressureEnabled) {
      this.pressureTail = new LivePressureTail(style.width);
    } else {
      this.lineCommands = new CenterlineCommands();
    }
  }

  finalize(points: readonly number[], first: number): StrokePathGeometry | undefined {
    const previous = this.stable;
    const current = previous?.centers ?? this.window(points, first, first + LIVE_STROKE_WINDOW);
    const nextStart = first + LIVE_STROKE_WINDOW;
    this.stable = this.stableWindow(points, nextStart);
    let geometry: StrokePathGeometry | undefined;
    if (this.style.pressureEnabled) {
      const successors = this.stable.centers.slice(1, 2);
      for (const piece of this.pressurePieces(current, successors, false)) {
        this.pendingPieces.push(piece);
        this.extendPendingBounds();
        this.maximumPendingPieces = Math.max(this.maximumPendingPieces, this.pendingPieces.length);
        if (this.pendingPieces.length === 64) {
          const prepared = tryPrepareLivePressureWindow(this.pendingPieces);
          const window = prepared === undefined ? undefined : completeLivePressureWindow(prepared);
          if (window === undefined) {
            this.deferredGeometryPreparation = true;
            this.committedWindows.length = 0;
          } else if (!this.deferredGeometryPreparation) {
            this.committedWindows.push(window);
          }
          geometry = [
            {
              d:
                window === undefined
                  ? serializePressureCapsules(this.pendingPieces)
                  : serializePressureWindows([window]),
              paint: "fill",
            },
          ];
          this.finalizedBounds = this.pendingPieceBounds;
          this.pendingPieces.length = 0;
          this.pendingPieceBounds = undefined;
        }
      }
    } else {
      const d = previous?.path ?? buildCenterline(current);
      this.centerlinePaths.push(d);
      geometry = [{ d, paint: "stroke" }];
      this.finalizedBounds = previous?.bounds ?? this.centerBounds(current);
    }
    this.pendingPiecesPath = this.style.pressureEnabled
      ? serializePressureCapsules(this.pendingPieces)
      : "";
    this.previousCenters = current.slice(-2, -1);
    return geometry;
  }

  get maximumPendingPressurePieces(): number {
    return this.maximumPendingPieces;
  }

  prepareCommit(): boolean {
    if (!this.style.pressureEnabled || this.deferredGeometryPreparation) {
      return this.deferredGeometryPreparation;
    }
    const centers =
      this.stable === undefined
        ? this.tailCenters
        : [...this.stable.centers, ...this.tailCenters.slice(1)];
    const pieces = [...this.pendingPieces, ...this.pressurePieces(centers, [], true)];
    const prepared: LivePressureWindowPreparation[] = [];
    for (let start = 0; start < pieces.length; start += 64) {
      const window = tryPrepareLivePressureWindow(pieces.slice(start, start + 64));
      if (window === undefined) {
        this.deferredGeometryPreparation = true;
        this.committedWindows.length = 0;
        return true;
      }
      prepared.push(window);
    }
    this.commitWindows = prepared;
    return false;
  }

  preview(points: readonly number[], first: number): StrokePathGeometry {
    const last = points.length / 3 - 1;
    if (last >= first + LIVE_STROKE_WINDOW + 2) {
      this.stable ??= this.stableWindow(points, first);
    }
    const start = this.stable === undefined ? first : first + LIVE_STROKE_WINDOW;
    const ending = this.window(points, start, last);
    let bounds = this.centerBounds(ending);
    if (this.stable !== undefined) {
      bounds = unionBounds(this.stable.bounds, bounds);
    }
    this.previewBounds =
      this.pendingPieceBounds === undefined ? bounds : unionBounds(bounds, this.pendingPieceBounds);
    if (this.style.pressureEnabled) {
      this.tailCenters = ending;
      const d =
        this.pendingPiecesPath + (this.stable?.path ?? "") + this.pressureTail!.path(ending);
      this.tail = [{ d, paint: "fill" }];
    } else {
      const d = buildCenterline(ending, this.stable?.path, this.lineCommands);
      this.tail = [{ d, paint: "stroke" }];
    }
    return this.tail;
  }

  finish(points: readonly number[]): StrokePathGeometry {
    if (this.tail === undefined) {
      throw new RangeError("A live stroke requires geometry.");
    }
    if (this.style.pressureEnabled) {
      return [
        {
          d: serializePressureWindows(this.pressureWindows(points) ?? []),
          paint: "fill",
        },
      ];
    }
    const paths = [...this.centerlinePaths, this.tail[0]!.d];
    return [
      {
        d: paths
          .map((path, index) => (index === 0 ? path : path.slice(path.search(/[LQ]/))))
          .join(""),
        paint: "stroke",
      },
    ];
  }

  pressureWindows(points: readonly number[]): readonly PressureWindow[] | undefined {
    if (!this.style.pressureEnabled) {
      return undefined;
    }
    if (this.deferredGeometryPreparation) {
      return (this.completedWindows ??= this.prepareDeferredWindows(points));
    }
    if (this.completedWindows !== undefined) {
      return this.completedWindows;
    }
    const tail = (this.commitWindows ?? []).map(completeLivePressureWindow);
    this.commitWindows = undefined;
    return (this.completedWindows = [...this.committedWindows, ...tail]);
  }

  private prepareDeferredWindows(points: readonly number[]): readonly PressureWindow[] {
    const centers = simplifyStrokeCenters(smoothStrokeCenters(points), this.style.width, true);
    const pieces: PressureOutlinePiece[] = [];
    visitPreparedPressureOutline(centers, this.style.width, (piece) => {
      pieces.push(piece);
      return false;
    });
    return preparePressureWindows(pieces);
  }

  memoryUsage(): number {
    const windows = this.committedWindows.reduce(
      (bytes, window) => bytes + pressureWindowMemoryUsage(window),
      0,
    );
    const pieces = this.pendingPieces.reduce(
      (bytes, piece) => bytes + pressureOutlinePieceMemoryUsage(piece),
      0,
    );
    const centers =
      this.previousCenters.length +
      this.tailCenters.length +
      this.smoothed.length +
      (this.stable?.centers.length ?? 0);
    const paths = this.centerlinePaths.reduce(
      (bytes, path) => bytes + path.length * 2,
      (this.pendingPiecesPath.length + (this.stable?.path.length ?? 0)) * 2,
    );
    const commit = (this.commitWindows ?? []).reduce(
      (bytes, window) =>
        bytes +
        pressureWindowMemoryUsage({ kind: "path-window", loops: window.union.contours }) +
        window.pieces.reduce((total, piece) => total + pressureOutlinePieceMemoryUsage(piece), 0),
      0,
    );
    const bounds = [
      this.stable?.bounds,
      this.pendingPieceBounds,
      this.lastPiecesBounds,
      this.finalizedBounds,
      this.previewBounds,
    ].reduce((bytes, value) => bytes + (value === undefined ? 0 : 32), 0);
    return (
      windows +
      pieces +
      commit +
      centers * 24 +
      this.simplification.memoryUsage() +
      (this.lineCommands?.memoryUsage() ?? 0) +
      paths +
      bounds +
      (this.pressureTail?.memoryUsage() ?? 0) +
      (this.tail?.[0]?.d.length ?? 0) * 2
    );
  }

  private stableWindow(points: readonly number[], first: number): StableWindow {
    const centers = this.window(points, first, first + LIVE_STROKE_WINDOW);
    const path = this.pressureTail?.path(centers) ?? buildCenterline(centers);
    return { centers, bounds: this.centerBounds(centers), path };
  }

  private window(points: readonly number[], first: number, last: number): StrokeCenter[] {
    // Only the tip can be replaced. The three-point smoother can therefore
    // change just the last two previous centers, even after a coalesced batch.
    const centers = this.smoothed;
    centers.length = this.smoothedStart === first ? Math.max(0, centers.length - 2) : 0;
    this.simplification.retain(centers.length, this.style.pressureEnabled);
    this.smoothedStart = first;
    const count = points.length / 3;
    for (let index = first + centers.length; index <= last; index += 1) {
      centers.push(strokeCenterAt(points, index, count));
    }
    return simplifyStrokeCenters(
      centers,
      this.style.width,
      this.style.pressureEnabled,
      this.simplification,
    );
  }

  private pressurePieces(
    centers: readonly StrokeCenter[],
    successors: readonly StrokeCenter[],
    final: boolean,
  ): PressureOutlinePiece[] {
    const context = [...this.previousCenters, ...centers, ...successors];
    this.lastPiecesBounds = this.centerBounds(context);
    const firstBoundary = this.previousCenters.length === 0 ? null : this.previousCenters.length;
    const lastBoundary = final ? null : context.length - successors.length - 1;
    const pieces: PressureOutlinePiece[] = [];
    visitPreparedPressureOutline(
      context,
      this.style.width,
      (piece) => {
        pieces.push(piece);
        return false;
      },
      { firstBoundary, lastBoundary },
    );
    return pieces;
  }

  private centerBounds(centers: readonly StrokeCenter[]): Bounds {
    return expandBounds(boundsFromPoints(centers), this.paintWidth / 2);
  }

  private extendPendingBounds(): void {
    this.pendingPieceBounds =
      this.pendingPieceBounds === undefined
        ? this.lastPiecesBounds
        : unionBounds(this.pendingPieceBounds, this.lastPiecesBounds!);
  }
}

import type { BoxShapeElementV1, StrokeElementV1 } from "../../../../src/domain/schema/public";

import { describe, expect, it, vi } from "vitest";
import { EraserSweep } from "../../../../src/editor/gestures/eraser-gesture";
import { eraserQuery } from "../../../fixtures/editor/eraser-query";
import { indexedStroke } from "../../../fixtures/editor/stroke";
import { validateInkElementV1 } from "../../../../src/domain/schema/public";

const scheduler = {
  isCancelled: () => false,
  shouldYield: () => false,
  yieldControl: async () => undefined,
};

const rectangle: BoxShapeElementV1 = {
  id: "shape",
  kind: "rectangle",
  createdAt: 1,
  rotation: 0,
  pivot: { x: 50, y: 50 },
  x: 40,
  y: 40,
  width: 20,
  height: 20,
  style: {
    outlineColor: { type: "rgba", value: "#000000FF" },
    outlineWidth: 2,
    outlineOpacity: 1,
    outlineStyle: "solid",
    fillColor: null,
    fillOpacity: 0,
  },
};

it("leaves locked elements intact and does not prepare their text geometry or fade", async () => {
  const fade = { setCandidateFade: vi.fn(), clearCandidateFade: vi.fn() };
  const getTextGeometry = vi.fn();
  const sweep = new EraserSweep(
    { x: 0, y: 50 },
    4,
    {
      beginQuery: () => eraserQuery([rectangle.id]),
      getElement: () => ({ ...rectangle, locked: true }),
      getTextGeometry,
    },
    fade,
  );
  sweep.update({ x: 100, y: 50 });
  const remove = vi.fn(() => true);
  await expect(sweep.commit(remove, scheduler)).resolves.toBe(false);
  expect(remove).not.toHaveBeenCalled();
  expect(getTextGeometry).not.toHaveBeenCalled();
  expect(fade.setCandidateFade).not.toHaveBeenCalled();
});

describe("eraser sweep", () => {
  it("keeps candidates in the model until one atomic removal commit", async () => {
    const setFade = vi.fn();
    const clearFade = vi.fn();
    const sweep = new EraserSweep(
      { x: 0, y: 50 },
      4,
      { beginQuery: () => eraserQuery(["shape"]), getElement: () => rectangle },
      { setCandidateFade: setFade, clearCandidateFade: clearFade },
    );
    sweep.update({ x: 100, y: 50 });
    expect(setFade).toHaveBeenLastCalledWith(new Set(["shape"]));
    const remove = vi.fn(() => true);
    await expect(sweep.commit(remove, scheduler)).resolves.toBe(true);
    expect(remove).toHaveBeenCalledOnce();
    expect(clearFade).toHaveBeenCalledOnce();
  });
});

describe("eraser resource limits", () => {
  it("cancels time-sliced finalization without a partial removal", async () => {
    const pointCount = 4_096;
    const target = { x: pointCount - 1, y: 100 };
    const short = { ...indexedStroke(1), pivot: target, points: [target.x, target.y, 0.5] };
    const long = createLongStroke(pointCount);
    const elements = new Map([
      [short.id, short],
      [long.id, long],
    ]);
    const original = structuredClone([...elements.values()]);
    expect(original.every((element) => validateInkElementV1(element).ok)).toBe(true);

    let faded: ReadonlySet<string> = new Set();
    const sweep = new EraserSweep(
      { x: target.x, y: 50 },
      1,
      {
        getElement: (id) => elements.get(id),
        beginQuery: ({ maxY }) => eraserQuery(maxY >= target.y ? [short.id, long.id] : []),
      },
      {
        setCandidateFade: (ids) => {
          faded = new Set(ids);
        },
        clearCandidateFade: () => {
          faded = new Set();
        },
      },
    );
    expect(sweep.enqueueBatch([target])).toBe("accepted");
    const remove = vi.fn((ids: ReadonlySet<string>) => {
      for (const id of ids) {
        elements.delete(id);
      }
      return true;
    });
    let cancelled = false;
    const yieldControl = vi.fn(async () => {
      await Promise.resolve();
      expect(faded).toEqual(new Set([short.id]));
      expect(sweep.retainedSweepCount).toBeGreaterThan(0);
      cancelled = true;
    });

    await expect(
      sweep.commit(remove, {
        isCancelled: () => cancelled,
        shouldYield: () => true,
        yieldControl,
      }),
    ).resolves.toBe(false);
    expect(yieldControl).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    expect([...elements.values()]).toEqual(original);
    expect(faded.size).toBe(0);
  });
});

function createLongStroke(pointCount: number): StrokeElementV1 {
  const points: number[] = [];
  for (let index = 0; index < pointCount; index += 1) {
    points.push(index, 100, 0.5);
  }
  return {
    ...indexedStroke(2),
    pivot: { x: (pointCount - 1) / 2, y: 100 },
    points,
  };
}

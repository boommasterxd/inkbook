import { expect, it } from "vitest";
import { ElementStore } from "../../../../src/domain/store/public";
import { indexedStroke } from "../../../fixtures/editor/stroke";
import { scaleStrokeForReplacement } from "../../../../src/domain/elements/stroke-replacement-proof";

it("keeps a resized stroke and its Undo independent of mutable preview samples", async () => {
  const initial = indexedStroke(1);
  const store = new ElementStore([initial]);
  const source = store.get(initial.id)!.element;
  if (source.kind !== "stroke") {
    throw new Error("Missing stroke.");
  }
  const scheduler = { shouldYield: () => false, yieldControl: async () => undefined };
  const samples = new Float64Array([280, 410, 0.5]);
  const draft = scaleStrokeForReplacement(source, samples, { x: 280, y: 410 });

  samples[2] = 2;
  await expect(store.prepareElementReplacement([draft], scheduler)).rejects.toThrow(RangeError);
  samples[2] = 0.5;
  const prepared = await store.prepareElementReplacement([draft], scheduler);
  samples.fill(0);
  expect(store.get(initial.id)!.element).toEqual(initial);
  const applied = store.commitPreparedElementReplacement(prepared.token!);
  expect(store.get(initial.id)!.element).toMatchObject({
    points: new Float64Array([280, 410, 0.5]),
  });
  expect(store.getMaximumBottom()).toBe(411);

  const undo = await store.prepareElementReplacement(applied.history!.previous, scheduler);
  store.commitPreparedElementReplacement(undo.token!);
  expect(store.get(initial.id)!.element).toEqual(initial);
  expect(store.getMaximumBottom()).toBe(21);
});

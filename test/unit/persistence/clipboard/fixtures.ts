import type {
  ArrowElementV1,
  BoxShapeElementV1,
  FontResourceV2,
  PageV1,
  TextElementV2,
} from "../../../../src/domain/schema/public";
import { Platform } from "obsidian";
import { TestWorkScheduler } from "../../../fixtures/persistence/work-scheduler";
import { createFontResource } from "../../../../src/persistence/fonts/font-resources";
import { textElement as schemaTextElement } from "../../domain/schema/fixtures";

export const RECTANGLE_ID = "11111111-1111-4111-8111-111111111111";
export const ARROW_ID = "22222222-2222-4222-8222-222222222222";
export const EXTERNAL_ID = "33333333-3333-4333-8333-333333333333";

export function textElement(source = "Text"): TextElementV2 {
  const base = schemaTextElement();
  return {
    ...base,
    id: EXTERNAL_ID,
    createdAt: 1,
    kind: "text",
    x: 0,
    y: 0,
    width: 100,
    height: 30,
    rotation: 0,
    pivot: { x: 50, y: 15 },
    source,
    style: {
      ...base.style,
      fontFamily: "inter",
      fontSize: 20,
    },
    layout: {
      version: 1,
      lines: [
        {
          x: 0,
          y: 0,
          width: 100,
          height: 30,
          baseline: 20,
          runs: [{ text: source, start: 0, end: source.length, x: 0, width: 100 }],
        },
      ],
    },
  };
}

const validFonts = new Map<string, Promise<FontResourceV2>>();

/** Reuse immutable admitted asset bytes while each scenario keeps its own mutable records. */
export async function validFontResource(
  weight = 400,
  style: "normal" | "italic" = "normal",
): Promise<FontResourceV2> {
  const key = `${weight}-${style}`;
  let pending = validFonts.get(key);
  if (pending === undefined) {
    pending = loadFont(weight, style);
    validFonts.set(key, pending);
  }
  return { ...(await pending) };
}

async function loadFont(weight: number, style: "normal" | "italic"): Promise<FontResourceV2> {
  if (!Platform.isDesktop) {
    throw new Error("Asset fixtures require desktop test runtime.");
  }
  const { readFile } = await import("node:fs/promises");
  const root = new URL("../../../../src/persistence/fonts/assets/", import.meta.url);
  const bytes = new Uint8Array(await readFile(new URL(`inter-${weight}-${style}.woff2`, root)));
  return createFontResource(bytes, { family: "inter", weight, style }, new TestWorkScheduler());
}

const outlineStyle = {
  outlineColor: { type: "rgba" as const, value: "#000000FF" as const },
  outlineWidth: 4 as const,
  outlineOpacity: 1,
  outlineStyle: "solid" as const,
};

export const rectangle = (): BoxShapeElementV1 => ({
  id: RECTANGLE_ID,
  createdAt: 1_000,
  kind: "rectangle",
  x: 100,
  y: 100,
  width: 100,
  height: 80,
  rotation: 0,
  pivot: { x: 150, y: 140 },
  style: { ...outlineStyle, fillColor: null, fillOpacity: 0 },
});

export const arrow = (targetId = RECTANGLE_ID): ArrowElementV1 => ({
  id: ARROW_ID,
  createdAt: 1_001,
  kind: "arrow",
  start: { x: 100, y: 100 },
  end: { x: 40, y: 40 },
  bend: null,
  startConnection: {
    targetId,
    anchor: { kind: "box", position: "top-left" },
  },
  endConnection: null,
  startNode: "none",
  endNode: "arrow",
  rotation: 0,
  pivot: { x: 70, y: 70 },
  style: outlineStyle,
});

export const page = (): PageV1 => ({
  innerWidth: 2000,
  margin: 24.3,
  background: { type: "none" },
  activeBufferLines: 3,
  lockedBufferLines: 0,
});

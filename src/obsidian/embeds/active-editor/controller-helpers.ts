import type { BackgroundSpacing, BackgroundType } from "../../menus/editor-menu-types";
import type { EditorTool, InputPoint, PointerSample } from "../../../editor/input/index";
import type { ShapeId, ToolId, ToolbarAction, ToolbarState } from "../../../rendering/ui/index";
import type { InkbookSettingsV4 } from "../../../domain/settings/types";
import type { PageV1 } from "../../../domain/schema/public";

const SPACING_VALUES = {
  lines: { s: 25, m: 33.333333333333336, l: 50, xl: 100 },
  pattern: { s: 25, m: 33.333333333333336, l: 50, xl: 100 },
} as const;

export function activeEditorWindow(container: HTMLElement): Window {
  const ownerWindow = container.ownerDocument.defaultView;
  if (ownerWindow === null) {
    throw new Error("The active editor requires an owning window.");
  }
  return ownerWindow;
}

export function isTool(action: ToolbarAction): action is ToolId {
  return (
    action === "select" ||
    action === "eraser" ||
    action === "draw" ||
    action === "highlighter" ||
    action === "straight-highlighter" ||
    action === "text" ||
    action === "shape"
  );
}

export function isClipboardAction(
  action: string,
): action is "copy" | "copy-text" | "copy-element" | "cut" | "paste" {
  return (
    action === "copy" ||
    action === "copy-text" ||
    action === "copy-element" ||
    action === "cut" ||
    action === "paste"
  );
}

export function isShapeTool(tool: EditorTool): tool is ShapeId {
  return toolbarTool(tool) === "shape";
}

export function sameSelectionMembers(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false;
    }
  }
  return true;
}

function toolbarTool(tool: EditorTool): ToolId {
  return tool === "line" ||
    tool === "arrow" ||
    tool === "rectangle" ||
    tool === "ellipse" ||
    tool === "triangle" ||
    tool === "octagon" ||
    tool === "star" ||
    tool === "parallelogram" ||
    tool === "diamond" ||
    tool === "coordinate-system" ||
    tool === "table"
    ? "shape"
    : tool;
}

export function normalizePointerType(pointerType: string): PointerSample["pointerType"] {
  return pointerType === "pen" || pointerType === "touch" ? pointerType : "mouse";
}

export function pointerSampleFromEvent(
  point: InputPoint,
  event: Pick<PointerEvent, "pointerId" | "pointerType" | "pressure">,
): PointerSample {
  return {
    ...point,
    pointerId: event.pointerId,
    pointerType: normalizePointerType(event.pointerType),
    pressure: event.pressure,
  };
}

interface NavigatorWithUserAgentData extends Navigator {
  readonly userAgentData: { readonly platform: string };
}

export function isMacPlatform(navigator: Navigator): boolean {
  return hasUserAgentData(navigator) && /macOS|iOS/u.test(navigator.userAgentData.platform);
}

function hasUserAgentData(navigator: Navigator): navigator is NavigatorWithUserAgentData {
  if (!("userAgentData" in navigator)) {
    return false;
  }
  const data: unknown = navigator.userAgentData;
  return typeof data === "object" && data !== null && "platform" in data;
}

export function backgroundState(page: PageV1): {
  readonly spacing: BackgroundSpacing | null;
  readonly type: BackgroundType;
} {
  if (page.background.type === "none") {
    return { spacing: null, type: "none" };
  }
  const currentSpacing = page.background.spacing;
  const values = page.background.type === "lines" ? SPACING_VALUES.lines : SPACING_VALUES.pattern;
  const sizes: readonly BackgroundSpacing[] = ["s", "m", "l"];
  const spacing = sizes.find((size) => values[size] === currentSpacing) ?? "m";
  return { spacing, type: page.background.type };
}

export type BackgroundSpacingDefaults = InkbookSettingsV4["pageDefaults"]["backgroundSpacing"];

export type DrawingPreferences = Pick<
  InkbookSettingsV4,
  "snapping" | "holdToShape" | "copyTextFieldsAsText"
>;

function backgroundForType(
  type: BackgroundType,
  defaults: BackgroundSpacingDefaults,
): PageV1["background"] {
  if (type === "none") {
    return { type };
  }
  if (type === "lines") {
    return { type, spacing: defaults.lines };
  }
  if (type === "dots") {
    return { type, spacing: defaults.dots };
  }
  return { type, spacing: defaults.squares };
}

export function pageWithBackgroundSpacing(page: PageV1, spacing: BackgroundSpacing): PageV1 | null {
  if (page.background.type === "none") {
    return null;
  }
  const background =
    page.background.type === "lines"
      ? { type: "lines" as const, spacing: SPACING_VALUES.lines[spacing] }
      : { type: page.background.type, spacing: SPACING_VALUES.pattern[spacing] };
  return { ...page, background };
}

export function pageWithBackgroundType(
  page: PageV1,
  type: BackgroundType,
  defaults: BackgroundSpacingDefaults,
): PageV1 {
  if (page.background.type === type) {
    return page;
  }
  return { ...page, background: backgroundForType(type, defaults) };
}

export function createToolbarState(options: {
  actionConfirmation?: ToolbarState["actionConfirmation"];
  activeTool: EditorTool;
  canPaste: boolean;
  canRedo: boolean;
  canUndo: boolean;
  fingerDrawingEnabled: boolean;
  fingerDrawingAvailable: boolean;
  hasSelection: boolean;
  openFlyout: ToolbarState["openFlyout"];
  pasteVisible: boolean;
}): ToolbarState {
  return {
    actionConfirmation: options.actionConfirmation ?? null,
    activeTool: toolbarTool(options.activeTool),
    canPaste: options.canPaste,
    canRedo: options.canRedo,
    canUndo: options.canUndo,
    fingerDrawingAvailable: options.fingerDrawingAvailable,
    fingerDrawingEnabled: options.fingerDrawingEnabled,
    hasSelection: options.hasSelection,
    openFlyout: options.openFlyout,
    pasteVisible: options.pasteVisible,
  };
}

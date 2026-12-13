import * as Settings from "../../../src/domain/settings";
import type { MenuItemPort, MenuPort, MenuPosition } from "../../../src/obsidian/menus/index";
import { ActiveEditorController } from "../../../src/obsidian/embeds/active-editor/controller";
import { ActiveEditorHistory } from "../../../src/obsidian/embeds/active-editor/history";
import type { BrowserScrollElement } from "../../../src/obsidian/scrolling/index";
import type { EditableDocumentModel } from "../../../src/obsidian/embeds/document-session/document-model-port";
import { ElementSceneStore } from "../../../src/obsidian/embeds/active-editor/scene-store";
import { ElementStore } from "../../../src/domain/store/public";
import { SvgSceneRenderer } from "../../../src/rendering/scene/index";
import { attachActiveSceneInputListeners } from "../../../src/obsidian/embeds/active-scene/active-scene-input";
import { createDragElement } from "../../../src/editor/tools/public";

import { vi } from "vitest";
import { workSchedulerFromFrames } from "./work-scheduler";
export function createHarness() {
  const container = document.body.appendChild(document.createElement("div"));
  const owner = document.body;
  defineGeometry(container, owner);
  const store = new ElementStore([selectableElement()]);
  const sceneStore = new ElementSceneStore(store);
  const model = createActiveEditorModel(store);
  const menu = new RecordedMenu();
  const workScheduler = workSchedulerFromFrames(window);
  const renderer = new SvgSceneRenderer({
    container,
    layout: { readViewport: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
    page: model.page,
    reducedMotion: true,
    store: sceneStore,
    workScheduler,
  });
  const controller = new ActiveEditorController({
    applyZoomLayout: vi.fn(),
    backgroundSpacing: () => ({ dots: 25, lines: 25, squares: 25 }),
    container,
    defaults: Settings.createBuiltInSettings().toolDefaults,
    deviceSettings: Settings.createBuiltInDeviceSettings(),
    history: new ActiveEditorHistory(model),
    interruptLayoutForInput: vi.fn(),
    menuFactory: { create: () => menu, forEvent: () => menu },
    model,
    onCopyEmbed: vi.fn(),
    onDeleteEmbed: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onLock: vi.fn(),
    onFeedback: vi.fn(),
    onPageChanged: vi.fn(),
    onPagePreviewFinish: vi.fn(),
    onPagePreview: vi.fn(),
    onStateChanged: vi.fn(),
    renderIcon: vi.fn(),
    renderer,
    workScheduler,
    sceneStore,
    selectionMoveLayout: { begin: vi.fn(), finish: vi.fn(), updateBottom: vi.fn() },
    scrollOwner: owner,
    snapping: Settings.createBuiltInSettings().snapping,
    startupTool: "draw",
  });
  const removeInputListeners = attachActiveSceneInputListeners(renderer, controller);
  return {
    controller,
    dispose: () => {
      removeInputListeners();
      controller.dispose();
      renderer.destroy();
      sceneStore.release();
      container.remove();
    },
  };
}

function selectableElement() {
  return createDragElement({
    defaults: Settings.createBuiltInSettings().toolDefaults,
    end: { x: 200, y: 200 },
    identity: { createdAt: 1, id: "00000000-0000-4000-8000-000000000001" },
    start: { x: 50, y: 50 },
    tool: "rectangle",
  });
}

function createActiveEditorModel(store: ElementStore): EditableDocumentModel {
  return {
    mutationAvailability: "available",
    arrangeElements: vi.fn(),
    commitBandOrder: vi.fn(),
    commitElement: vi.fn(),
    commitElements: vi.fn(),
    commitPage: vi.fn(),
    commitPreparedElementMutation: vi.fn(() => null),
    commitPreparedElementReplacement: vi.fn(() => "noop" as const),
    encodeClipboard: vi.fn(async () => ({
      byteLength: 2,
      compactJson: "{}",
      customText: "INKBOOK/1:{}",
      fingerprint: "fixture",
      payload: { elements: [], format: "inkbook-elements", version: 1 },
      plainText: "INKBOOK/1:{}",
    })),
    page: {
      activeBufferLines: 3,
      background: { type: "none" },
      innerWidth: 2_000,
      lockedBufferLines: 1,
      margin: 24.3,
    },
    planClipboardPaste: vi.fn(async () => null),
    prepareElementMutation: vi.fn(async () => ({ status: "cancelled" as const, token: null })),
    prepareElementAppend: vi.fn(async () => ({ status: "cancelled" as const, token: null })),
    prepareElementArrangement: vi.fn(async () => ({ status: "cancelled" as const, token: null })),
    prepareElementRemoval: vi.fn(async () => ({ status: "cancelled" as const, token: null })),
    prepareElementReplacement: vi.fn(async () => ({ status: "cancelled" as const, token: null })),
    removeElements: vi.fn(),
    replaceElements: vi.fn(),
    revision: 0,
    setGestureActive: vi.fn(),
    store,
  };
}

function defineGeometry(container: HTMLElement, owner: BrowserScrollElement): void {
  container.getBoundingClientRect = () => rect(0, 0, 800, 600);
  owner.getBoundingClientRect = () => rect(0, 0, 800, 600);
  Object.defineProperties(owner, {
    clientHeight: { configurable: true, value: 600 },
    clientWidth: { configurable: true, value: 800 },
    scrollHeight: { configurable: true, value: 1_200 },
    scrollTop: { configurable: true, value: 0, writable: true },
  });
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    bottom: top + height,
    height,
    left,
    right: left + width,
    top,
    width,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

class RecordedMenu implements MenuPort {
  readonly positions: Array<{ readonly ownerDocument: Document; readonly position: MenuPosition }> =
    [];
  #onHide = (): void => undefined;

  addItem(configure: (item: MenuItemPort) => void): MenuPort {
    configure(chainableItem());
    return this;
  }

  addSeparator(): MenuPort {
    return this;
  }

  close(): void {
    this.#onHide();
  }

  onHide(callback: () => void): void {
    this.#onHide = callback;
  }

  showAtPosition(position: MenuPosition, ownerDocument: Document): MenuPort {
    this.positions.push({ ownerDocument, position });
    return this;
  }
}
function chainableItem(): MenuItemPort {
  const item: MenuItemPort = {
    onClick: () => item,
    setDisabled: () => item,
    setIcon: () => item,
    setIsLabel: () => item,
    setTitle: () => item,
    setWarning: () => item,
  };
  return item;
}

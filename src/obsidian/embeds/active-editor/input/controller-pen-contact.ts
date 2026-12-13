import {
  hasPenContact,
  usesPenContactLifecycle,
} from "../../../../editor/input/pointer-validation";
import type { ActiveEditorPointerOptions } from "./controller-pointer-options";
import type { PointerSample } from "../../../../editor/input/index";
import { interactionOwnsPointer } from "./pointer-ownership";

type PenContactOptions = Pick<
  ActiveEditorPointerOptions,
  "cursor" | "dispatch" | "getInput" | "handles" | "isEnabled"
>;

interface PenContactRoutes {
  readonly down: (event: PointerEvent) => void;
  readonly up: (event: PointerEvent) => void;
  readonly pointerOrCancel: (event: PointerEvent) => PointerSample | undefined;
}

export function routePenContact(
  event: PointerEvent,
  options: PenContactOptions,
  routes: PenContactRoutes,
): boolean {
  const input = options.getInput();
  const { interaction } = input;
  if (
    !usesPenContactLifecycle(event, options.cursor.penRole(event.pointerId), interaction) ||
    !options.isEnabled() ||
    options.handles.activePointerId !== undefined
  ) {
    return false;
  }
  const consumed = input.consumedPointerIds.includes(event.pointerId);
  if (!hasPenContact(event)) {
    if (consumed || interactionOwnsPointer(interaction, event.pointerId)) {
      routes.up(event);
    }
    return true;
  }
  if (consumed) {
    return true;
  }
  const penRole = options.cursor.penRole(event.pointerId);
  if (interaction === undefined && penRole !== "normal") {
    routes.down(event);
    return true;
  }
  if (
    input.activeTool === "select" ||
    interaction === undefined ||
    (interaction.phase !== "tool-gesture" && interaction.phase !== "eraser-gesture") ||
    interaction.pointerId !== event.pointerId ||
    interaction.penRole === penRole
  ) {
    return false;
  }
  const pointer = routes.pointerOrCancel(event);
  if (pointer === undefined) {
    return true;
  }
  options.dispatch({
    type: "pen-mode-change",
    ...pointer,
    penRole,
    controlOrMeta: event.ctrlKey || event.metaKey,
    shift: event.shiftKey,
    timestamp: event.timeStamp,
  });
  if (options.getInput().interaction === interaction) {
    return false;
  }
  if (event.cancelable) {
    event.preventDefault();
  }
  return true;
}

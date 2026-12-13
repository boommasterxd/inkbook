import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

import { bindOwnerGestures } from "../motion/toolbar-owner-gestures";

/** Binds one toolbar press owner and routes pop-out gestures to their owning window. */
export function useToolbarOwnerGestures(
  elementRef: RefObject<HTMLElement | null>,
  disabled: boolean,
) {
  const [state, setState] = useState({ local: false, gesture: "rest", hovering: false });
  useLayoutEffect(() => {
    const element = elementRef.current?.closest<HTMLButtonElement>("button") ?? null;
    const ownerWindow = element?.ownerDocument.defaultView;
    if (element === null || ownerWindow === undefined || ownerWindow === null) {
      return undefined;
    }
    return bindOwnerGestures(element, disabled, setState, ownerWindow !== window);
  }, [disabled, elementRef]);
  return state;
}

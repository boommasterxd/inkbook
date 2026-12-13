import type { Localization } from "../../../domain/localization";
import { bindElementLanguage } from "../../../rendering/localization/element-language";
import { setMenuSurfaceLabel } from "../menu-dom";
interface PanelLocaleOptions {
  readonly localization?: Localization | undefined;
  readonly kind: string;
  readonly readLabel?: () => string;
}
export function bindPanelLocale(
  surface: HTMLElement,
  options: PanelLocaleOptions,
  updates: (() => void)[],
): () => void {
  const { localization } = options;
  if (localization === undefined) {
    return () => undefined;
  }
  const releaseLanguage = bindElementLanguage(surface, localization);
  if (options.kind !== "dialog") {
    updates.push(() => {
      let key: Parameters<Localization["t"]>[0];
      if (options.kind === "style") {
        key = "editor.action.style";
      } else {
        if (options.kind === "background") {
          key = "editor.action.background";
        } else {
          key = "editor.ui.menu";
        }
      }
      const label = options.readLabel?.() ?? localization.t(key);
      if (surface.hasAttribute("aria-labelledby")) {
        setMenuSurfaceLabel(surface, label);
      } else {
        surface.setAttribute("aria-label", label);
      }
    });
  }
  const unsubscribe = localization.subscribe(() => updates.forEach((update) => update()));
  return () => {
    unsubscribe();
    releaseLanguage();
    updates.length = 0;
  };
}

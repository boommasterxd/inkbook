import { type MotionPreference, isReducedMotion } from "../../../rendering/motion/transitions";
import type { ImportExampleId } from "./import-example-images";
import type { Localization } from "../../../domain/localization";
import type { ObserveMotion } from "../../runtime/effective-motion";
import { SettingsPanelMotion } from "../settings-panel-motion";
import { createSettingsDisclosure } from "../settings-disclosure";
import { renderPagedItems } from "./paged-findings";
import { setIcon } from "obsidian";

export interface ImportViewState {
  selection?: Set<string>;
  page?: number;
  examples?: Map<string, ImportExampleId>;
  exampleSides?: Map<string, "before" | "after">;
  readonly findings: Map<string, { expanded: boolean; page?: number }>;
}

export interface ImportViewContext {
  readonly compactLayout: MediaQueryList;
  readonly state?: ImportViewState;
  readonly path?: string;
  readonly localization: Localization;
  readonly mutate: (update: () => void) => void;
  readonly readMotion: () => MotionPreference;
  readonly observeMotion?: ObserveMotion;
  readonly own: (dispose: () => void) => void;
}

export function renderImportIcon(container: HTMLElement, icon: string, cls: string): HTMLElement {
  const element = container.createSpan({ cls });
  element.setAttribute("aria-hidden", "true");
  setIcon(element, icon);
  return element;
}

export function renderImportFile(
  row: HTMLElement,
  source: { readonly path: string; readonly targetPath: string },
  selection: {
    readonly selected: boolean;
    readonly change: (selected: boolean) => void;
    readonly localization: Localization;
  },
): void {
  row.classList.add("inkbook-import-file-row");
  const label = row.createEl("label", { cls: "inkbook-import-file-choice" });
  const input = label.createEl("input");
  input.type = "checkbox";
  input.checked = selection.selected;
  input.dataset.inkbookImportSource = source.path;
  input.setAttribute(
    "aria-label",
    selection.localization.t("import.fileAria", { path: source.path }),
  );
  input.addEventListener("change", () => selection.change(input.checked));
  const copy = label.createSpan({ cls: "inkbook-import-file-copy" });
  const folder = source.path.slice(0, source.path.lastIndexOf("/") + 1);
  const original = copy.createSpan({ cls: "inkbook-import-file-original" });
  if (folder) {
    original.createSpan({ text: folder, cls: "inkbook-import-file-path" });
  }
  original.createEl("strong", {
    text: source.path.slice(folder.length),
    cls: "inkbook-import-file-name",
  });
  renderImportIcon(copy, "arrow-right", "inkbook-import-file-arrow");
  const target = copy.createSpan({ cls: "inkbook-import-file-target" });
  target.id = `inkbook-import-copy-${row.ownerDocument.defaultView!.crypto.randomUUID()}`;
  input.setAttribute("aria-describedby", target.id);
  const prefix = source.targetPath.startsWith(folder) ? folder : "";
  target.createSpan({
    text: selection.localization.t("import.copy") + " " + prefix,
    cls: "inkbook-menu-visually-hidden",
  });
  target.createSpan({ text: source.targetPath.slice(prefix.length) });
}

export function renderImportFinding(
  row: HTMLElement,
  message: string,
  paths: readonly string[],
  presentation: { readonly icon?: string; readonly tone: "caution" | "neutral" } = {
    icon: "triangle-alert",
    tone: "caution",
  },
): HTMLElement {
  row.classList.add("inkbook-import-finding-row");
  row.dataset.tone = presentation.tone;
  if (presentation.icon) {
    renderImportIcon(row, presentation.icon, "inkbook-import-file-icon");
  }
  const copy = row.createDiv({ cls: "inkbook-import-finding-copy" });
  const source = paths.find((path) => message.startsWith(`${path}: `));
  copy.createSpan({
    text: source === undefined ? message : message.slice(source.length + 2),
    cls: "inkbook-import-finding-message",
  });
  if (source !== undefined) {
    copy.createSpan({ text: source, cls: "inkbook-import-finding-source" });
  }
  return copy;
}

export function renderImportFindings(
  container: HTMLElement,
  options: {
    readonly label: string;
    readonly id?: string;
    readonly count: number;
    readonly icon: string;
    readonly entry: (row: HTMLElement, index: number, pageContext: ImportViewContext) => void;
  },
  context: ImportViewContext,
): void {
  const { label, count, icon, entry } = options;
  if (count === 0) {
    return;
  }
  renderImportDisclosure(
    container,
    {
      id: options.id ?? icon,
      title: label,
      count: context.localization.number(count),
      icon,
      populate: (content, scope) => {
        renderPagedItems(content, {
          label,
          localization: context.localization,
          state: scope.state,
          count,
          entry: (row, index) => entry(row, index, scope.context),
          releasePage: scope.release,
          mutate: context.mutate,
        });
      },
    },
    context,
  );
}

/** Shared lazy disclosure and lifetime for review findings and optional import help. */
export function renderImportDisclosure(
  container: HTMLElement,
  options: {
    readonly id: string;
    readonly title: string;
    readonly count?: string;
    readonly icon: string;
    readonly populate: (
      content: HTMLElement,
      scope: {
        readonly context: ImportViewContext;
        readonly state: { expanded: boolean; page?: number };
        readonly release: () => void;
      },
    ) => void;
  },
  context: ImportViewContext,
): void {
  const stateKey = `${context.path ?? ""}/${options.id}`;
  const state = context.state?.findings.get(stateKey) ?? { expanded: false };
  context.state?.findings.set(stateKey, state);
  const disclosure = createSettingsDisclosure(container, {
    title: options.title,
    expanded: state.expanded,
    panelId: `inkbook-import-${container.ownerDocument.defaultView!.crypto.randomUUID()}`,
    sectionClass: "inkbook-import-disclosure",
    contentClass: "inkbook-import-disclosure-content",
    triggerClass: "inkbook-import-disclosure-trigger",
    readMotion: context.readMotion,
    ...(context.observeMotion === undefined ? {} : { observeMotion: context.observeMotion }),
  });
  const leading = renderImportIcon(
    disclosure.trigger,
    options.icon,
    "inkbook-import-disclosure-icon",
  );
  disclosure.trigger.dataset.tone = options.icon === "triangle-alert" ? "caution" : "neutral";
  disclosure.trigger.prepend(leading);
  if (options.count !== undefined) {
    disclosure.title.createSpan({ cls: "inkbook-import-count", text: options.count });
  }
  disclosure.content.replaceChildren();
  const panelMotion = new SettingsPanelMotion(
    disclosure.panel,
    context.readMotion,
    context.observeMotion,
  );
  let populated = false;
  const pageDisposers: Array<() => void> = [];
  const pageContext: ImportViewContext = {
    ...context,
    path: stateKey,
    own: (dispose) => pageDisposers.push(dispose),
  };
  const releasePage = (): void => {
    for (const dispose of pageDisposers.splice(0)) {
      dispose();
    }
  };
  const toggle = (): void => {
    const expanded = disclosure.trigger.getAttribute("aria-expanded") !== "true";
    context.mutate(() => {
      if (expanded && !populated) {
        options.populate(disclosure.content, { state, context: pageContext, release: releasePage });
        populated = true;
      }
      state.expanded = expanded;
      disclosure.trigger.setAttribute("aria-expanded", String(expanded));
      panelMotion.setExpanded(expanded);
      disclosure.setExpanded(
        expanded,
        isReducedMotion(
          context.readMotion(),
          container.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
            .matches,
        ),
      );
    });
  };
  disclosure.trigger.addEventListener("click", toggle);
  if (state.expanded) {
    options.populate(disclosure.content, { state, context: pageContext, release: releasePage });
    populated = true;
  }
  context.own(() => {
    releasePage();
    disclosure.trigger.removeEventListener("click", toggle);
    disclosure.dispose();
    panelMotion.dispose();
  });
}

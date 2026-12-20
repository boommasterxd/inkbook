import {
  type ImportViewContext,
  renderImportDisclosure,
  renderImportFinding,
  renderImportFindings,
  renderImportIcon,
} from "./import-findings";
import type { ImportPreviewFinding } from "./preview-findings";
import { englishImportWarning } from "../../../persistence/import/obsidian-ink/warnings";
import { importDiagnosticText } from "./import-diagnostic-text";
import { quantity } from "./import-quantity";
import { renderImportExamples } from "./import-examples";
import { renderPagedItems } from "./paged-findings";

const CATEGORIES = [
  { category: "difference", label: "import.differences", icon: "paintbrush" },
  { category: "warning", label: "import.warnings", icon: "triangle-alert" },
  { category: "skipped", label: "import.skipped", icon: "circle-slash" },
] as const;

const FINDING_EXAMPLES = [
  ["legacyBrush", "print", "pen-tool"],
  ["squareCorners", "corners", "square"],
  ["nativeBrush", "diagram", "pen-tool"],
  ["nativePrecision", "precision", "ruler"],
] as const;

/** Replaces only selection-dependent findings while retaining the file list and its focus. */
export function createPreviewFindingsView(container: HTMLElement, context: ImportViewContext) {
  const region = container.createDiv({ cls: "inkbook-import-review-findings" });
  const disposers: Array<() => void> = [];
  let current: readonly ImportPreviewFinding[] | undefined;
  let hadWarnings = false;
  const release = (): void => {
    for (const dispose of disposers.splice(0)) {
      dispose();
    }
  };
  context.own(release);
  return (findings: readonly ImportPreviewFinding[]): void => {
    if (findings === current) {
      return;
    }
    current = findings;
    hadWarnings ||= findings.some((item) => item.category === "warning");
    release();
    region.replaceChildren();
    renderPreviewFindings(
      region,
      findings,
      { ...context, own: (dispose) => disposers.push(dispose) },
      { hadWarnings },
    );
  };
}

export function renderPreviewFindings(
  container: HTMLElement,
  findings: readonly ImportPreviewFinding[],
  context: ImportViewContext,
  selection?: { readonly hadWarnings: boolean },
): void {
  for (const presentation of CATEGORIES) {
    const groups = findings.filter((finding) => finding.category === presentation.category);
    const compare = selection !== undefined && presentation.category === "difference";
    if (presentation.category === "warning" && selection?.hadWarnings && groups.length === 0) {
      // Preserve the row when a checkbox clears the last warning, so the file list stays put.
      const cleared = container.createDiv({ cls: "inkbook-import-warnings-cleared" });
      renderImportIcon(cleared, "check", "inkbook-import-file-icon");
      cleared.createSpan({ text: context.localization.t("import.warningsCleared") });
      continue;
    }
    if (compare && groups.length === 0) {
      renderImportDisclosure(
        container,
        {
          id: "examples",
          title: context.localization.t("import.examples"),
          icon: "columns-2",
          populate: (content, scope) => renderImportExamples(content, scope.context, "diagram"),
        },
        context,
      );
      continue;
    }
    renderImportFindings(
      container,
      {
        ...presentation,
        label: context.localization.t(presentation.label),
        id: presentation.label,
        count: groups.length,
        entry: (row, index, pageContext) => {
          const finding = groups[index]!;
          row.classList.add("inkbook-import-review-finding");
          const message =
            finding.warningCode === undefined
              ? importDiagnosticText(context.localization, finding.message, finding.diagnostic)
              : context.localization.t(`import.warning.${finding.warningCode}`);
          const findingContext = {
            ...pageContext,
            path: `${pageContext.path ?? ""}/${encodeURIComponent(finding.warningCode ?? finding.message)}`,
          };
          if (compare && renderFindingExample(row, finding, findingContext, message)) {
            return;
          }
          const copy = renderImportFinding(row, message, [], {
            tone: finding.category === "warning" ? "caution" : "neutral",
          });
          renderAffectedPaths(copy, finding, findingContext);
        },
      },
      context,
    );
  }
}

function renderFindingExample(
  container: HTMLElement,
  finding: ImportPreviewFinding,
  context: ImportViewContext,
  message: string,
): boolean {
  const match = FINDING_EXAMPLES.find(([code]) =>
    finding.warningCode === undefined
      ? finding.message === englishImportWarning(code)
      : finding.warningCode === code,
  );
  if (!match) {
    return false;
  }
  const [code, id, icon] = match;
  container.classList.add("inkbook-import-topic");
  renderImportDisclosure(
    container,
    {
      id: code,
      title: context.localization.t(`import.topic.${code}`),
      icon,
      populate: (content, scope) => {
        content.createEl("p", { text: message, cls: "inkbook-import-topic-summary" });
        renderImportExamples(content, scope.context, id);
        renderAffectedPaths(content, finding, scope.context);
      },
    },
    context,
  );
  return true;
}

function renderAffectedPaths(
  container: HTMLElement,
  finding: ImportPreviewFinding,
  context: ImportViewContext,
): void {
  const groups = [
    { paths: finding.sources, label: "import.affectedFiles", noun: "handwriting" },
    { paths: finding.notes, label: "import.affectedNotes", noun: "note" },
  ] as const;
  const affected = groups.filter(({ paths }) => paths.length > 0);
  if (affected.length === 0) {
    return;
  }
  const { localization } = context;
  const title = affected
    .map(({ paths, noun }) => quantity(paths.length, noun, localization))
    .join(" · ");
  renderImportDisclosure(
    container,
    {
      id: "origins",
      title,
      icon: "files",
      populate: (content, scope) => {
        for (const { label: key, paths } of affected) {
          const group = content.createDiv({ cls: "inkbook-import-affected-paths" });
          const label = localization.t(key);
          group.createSpan({ text: label, cls: "inkbook-import-finding-detail" });
          const pageKey = `${scope.context.path}/${key}`;
          const state = context.state?.findings.get(pageKey) ?? { expanded: true };
          context.state?.findings.set(pageKey, state);
          renderPagedItems(group, {
            label,
            localization,
            count: paths.length,
            state,
            mutate: context.mutate,
            entry: (row, index) =>
              row.createSpan({ text: paths[index]!, cls: "inkbook-import-finding-source" }),
          });
        }
      },
    },
    context,
  );
}

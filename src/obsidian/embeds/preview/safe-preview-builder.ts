import type { PreviewTextAlternative } from "./preview-text-alternative";
import type { WorkScheduler } from "../../../domain/scheduling/work-scheduler";
import { configurePreviewSvg } from "./safe-preview-svg";
import { createImageReferenceScope } from "./preview-image-references";
import { decodeMetadataTextSteps } from "../../../persistence/documents/safe-svg-metadata";
import { findStaticSvgTokenSteps } from "../../../persistence/export/static-svg-scanner";
import { isSvgRoot } from "../embed-dom";
import { parseOpeningTag } from "../../../persistence/documents/svg-tag";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

interface PreviewBuildOptions {
  readonly checkpoint: (initial?: boolean) => Promise<void> | undefined;
  readonly isCancelled: () => boolean;
  readonly workScheduler: WorkScheduler;
  readonly configureElement?: (element: Element) => void;
  readonly textAlternative?: PreviewTextAlternative;
}

/** Only accepts a completely validated safe-envelope SVG, without importing unvalidated markup. */
export async function createPreviewSvgAsync(
  ownerDocument: Document,
  safeSvg: string,
  options: PreviewBuildOptions,
): Promise<SVGSVGElement | undefined> {
  const exhausted = (): boolean => options.workScheduler.shouldYield();
  const steps = buildPreviewSteps(ownerDocument, safeSvg, exhausted, options);
  let initial = true;
  while (true) {
    const pending = options.checkpoint(initial);
    if (pending !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for the shared budget before advancing the cursor.
      await pending;
    }
    initial = false;
    if (options.isCancelled()) {
      return undefined;
    }
    const step = steps.next();
    if (step.done) {
      return step.value;
    }
  }
}

function* findToken(
  input: string,
  token: string,
  start: number,
  exhausted: () => boolean,
): Generator<void, number> {
  const offset = yield* findStaticSvgTokenSteps(input, token, start, exhausted);
  if (offset < 0) {
    throw new Error("The validated Inkbook preview has incomplete markup.");
  }
  return offset;
}

function* skipNonGraphicMarkup(
  markup: string,
  safeSvg: string,
  cursor: number,
  exhausted: () => boolean,
  root: SVGSVGElement | undefined,
): Generator<void, number> {
  const closing = markup.startsWith("<metadata") ? "</metadata>" : "</style>";
  const endContent = yield* findToken(safeSvg, closing, cursor, exhausted);
  if (root !== undefined && parseOpeningTag(markup, 0)?.attributes.get("id") === "inkbook-fonts") {
    const style = root.ownerDocument.createElementNS(SVG_NAMESPACE, "style");
    style.setAttribute("id", "inkbook-fonts");
    style.textContent = safeSvg.slice(cursor, endContent);
    root.append(style);
  }
  return endContent + closing.length;
}

function appendElement(
  ownerDocument: Document,
  markup: string,
  parents: Element[],
  configureElement?: (element: Element) => void,
): Element {
  const tag = parseOpeningTag(markup, 0);
  if (
    tag === null ||
    !["svg", "g", "path", "text", "tspan", "defs", "image", "use"].includes(tag.name)
  ) {
    throw new Error("The validated Inkbook preview has unexpected markup.");
  }
  return appendParsedPreviewElement(ownerDocument, tag, parents, configureElement);
}

/** Creates one prevalidated SVG tag, sharing preview and export DOM ownership rules. */
export function appendParsedPreviewElement(
  ownerDocument: Document,
  tag: NonNullable<ReturnType<typeof parseOpeningTag>>,
  parents: Element[],
  configureElement?: (element: Element) => void,
): Element {
  const parent = parents[parents.length - 1];
  if (
    parent !== undefined &&
    tag.name === "g" &&
    tag.attributes.size === 1 &&
    tag.attributes.get("opacity") === "1"
  ) {
    // Neutral pressure groups retain their nesting without another DOM node.
    if (!tag.selfClosing) {
      parents.push(parent);
    }
    return parent;
  }
  const element = ownerDocument.createElementNS(SVG_NAMESPACE, tag.name);
  for (const [name, value] of tag.attributes) {
    if (name === "xml:space") {
      element.setAttributeNS("http://www.w3.org/XML/1998/namespace", name, value);
    } else {
      element.setAttribute(name, value);
    }
  }
  configureElement?.(element);
  parent?.append(element);
  if (!tag.selfClosing) {
    parents.push(element);
  }
  return element;
}

function* buildPreviewSteps(
  ownerDocument: Document,
  safeSvg: string,
  exhausted: () => boolean,
  options: PreviewBuildOptions,
): Generator<void, SVGSVGElement> {
  const parents: Element[] = [];
  const scopeImages = createImageReferenceScope();
  const configure = (element: Element) => {
    scopeImages(element);
    options.configureElement?.(element);
  };
  let root: SVGSVGElement | undefined;
  let cursor = 0;
  while (cursor < safeSvg.length) {
    const start = yield* findToken(safeSvg, "<", cursor, exhausted);
    if (start > cursor && parents[parents.length - 1]?.localName === "tspan") {
      const decoded = yield* decodeMetadataTextSteps(safeSvg.slice(cursor, start));
      if (decoded === null) {
        throw new Error("The validated Inkbook preview has invalid text.");
      }
      parents[parents.length - 1]!.textContent = decoded.text;
      options.textAlternative?.append(parents, decoded.text);
    }
    const end = yield* findToken(safeSvg, ">", start, exhausted);
    const markup = safeSvg.slice(start, end + 1);
    cursor = end + 1;
    if (markup.startsWith("<metadata") || markup.startsWith("<style")) {
      cursor = yield* skipNonGraphicMarkup(markup, safeSvg, cursor, exhausted, root);
      continue;
    }
    if (markup.startsWith("</")) {
      parents.pop();
      if (parents.length === 0) {
        break;
      }
      continue;
    }
    const element = appendElement(ownerDocument, markup, parents, configure);
    root ??= requirePreviewRoot(element);
    if (element.localName === "text" && parents[1]?.getAttribute("id") === "inkbook-content") {
      options.textAlternative?.beginField();
    }
    if (exhausted()) {
      yield;
    }
  }
  if (root?.localName !== "svg" || parents.length !== 0) {
    throw new Error("The validated Inkbook preview did not produce a complete SVG root.");
  }
  configurePreviewSvg(root);
  return root;
}

function requirePreviewRoot(element: Element): SVGSVGElement {
  if (!isSvgRoot(element)) {
    throw new Error("The validated Inkbook preview has an invalid SVG root.");
  }
  return element;
}

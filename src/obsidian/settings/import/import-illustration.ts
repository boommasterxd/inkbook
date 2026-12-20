/** Shared decorative SVG semantics for the scan and completion illustrations. */
export function createImportIllustration(container: HTMLElement, className: string): SVGSVGElement {
  const graphic = container.createSvg("svg");
  graphic.setAttribute("viewBox", "0 0 96 96");
  graphic.setAttribute("aria-hidden", "true");
  graphic.setAttribute("focusable", "false");
  graphic.classList.add(className);
  return graphic;
}

export function createImportPaper(container: HTMLElement) {
  const namespace = "http://www.w3.org/2000/svg";
  const graphic = createImportIllustration(container, "inkbook-import-scan");
  const paper = container.ownerDocument.createElementNS(namespace, "rect");
  for (const [name, value] of Object.entries({
    x: "22",
    y: "12",
    width: "52",
    height: "72",
    rx: "8",
  })) {
    paper.setAttribute(name, value);
  }
  paper.classList.add("inkbook-import-scan-paper");
  graphic.append(paper);
  const lines = [
    "M32 33 Q36 26 39 33 T47 33 T55 33 L64 31",
    "M32 47 Q37 40 41 47 T49 47 L62 45",
    "M32 61 Q37 54 42 61 T51 61 L57 59",
  ].map((data) => {
    const line = container.ownerDocument.createElementNS(namespace, "path");
    line.setAttribute("d", data);
    line.setAttribute("pathLength", "1");
    line.setAttribute("stroke-dasharray", "1");
    line.classList.add("inkbook-import-scan-ink");
    graphic.append(line);
    return line;
  });
  return { graphic, lines };
}

let nextImageScope = 0;

/** Local SVG fragment lookup shares the host document; every presentation gets its own IDs. */
export function createImageReferenceScope(): (element: Element) => void {
  const prefix = `inkbook-raster-${++nextImageScope}-`;
  return (element) => {
    if (element.localName === "image") {
      const id = element.getAttribute("id");
      if (id?.startsWith("inkbook-image-") === true) {
        element.setAttribute("id", prefix + id);
      }
    } else if (element.localName === "use") {
      const href = element.getAttribute("href");
      if (href?.startsWith("#inkbook-image-") === true) {
        element.setAttribute("href", `#${prefix}${href.slice(1)}`);
      }
    }
  };
}

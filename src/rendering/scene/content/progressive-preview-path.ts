import { CanonicalElementPathPreparation } from "../../../domain/geometry/canonical-element-path-preparation";
import type { InkElementV1 } from "../../../domain/schema/public";
import type { PreparedPressureGeometryPort } from "../../../domain/geometry/pressure/prepared-pressure-geometry";
import { buildElementPathParts } from "../../../domain/geometry/element-path";
import { localPressureGeometry } from "./stroke-position";
import { strokeLocalGeometry } from "../../../domain/geometry/stroke-position";

/** Scene adapter for the shared canonical contour preparation. */
export class ProgressivePreviewPath extends CanonicalElementPathPreparation {
  public constructor(element: InkElementV1, geometry?: PreparedPressureGeometryPort) {
    const local = localPressureGeometry(element, geometry);
    super(element, undefined, "path-only", local);
  }
}

export function immediatePreviewParts(element: InkElementV1) {
  return buildElementPathParts(element.kind === "stroke" ? strokeLocalGeometry(element) : element);
}

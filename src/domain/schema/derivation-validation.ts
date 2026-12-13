import {
  MAX_ELEMENT_CELLS,
  type SpatialBounds,
  spatialCellMembershipCount,
} from "../spatial/index";
import type { ElementValidationDerivation } from "./validation-types";
import type { InkElementV1 } from "./types";
import { assertSpatialBounds } from "../spatial/bounds";

export function validatedElementDerivationBounds(
  element: InkElementV1,
  derivation: ElementValidationDerivation,
): Readonly<SpatialBounds> {
  if (derivation.elementId !== element.id) {
    throw new TypeError("Element derivation does not match its element ID.");
  }
  assertSpatialBounds(derivation.bounds);
  const memberships = spatialCellMembershipCount(derivation.bounds);
  const overflow = memberships > MAX_ELEMENT_CELLS;
  if (
    derivation.spatialOverflow !== overflow ||
    derivation.spatialMemberships !== (overflow ? 0 : memberships)
  ) {
    throw new TypeError("Element derivation has inconsistent spatial capacity.");
  }
  return derivation.bounds;
}

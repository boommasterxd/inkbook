import type { PressureCapsule, PressureDisk } from "./pressure-joins";

export type PressureOutlinePiece =
  | PressureDisk
  | {
      readonly kind: "strip";
      readonly capsule: PressureCapsule;
      readonly width: number;
    };

import type { AutosaveObserver, ConfirmedBase } from "./types";
import type { MetadataGuardedFileRead } from "../save-ports";

export type SavedIdentity = Pick<ConfirmedBase, "outputHash" | "revision">;

export function confirmPersistence(
  observer: AutosaveObserver | undefined,
  path: string,
  { outputHash, revision }: SavedIdentity,
  readBack?: MetadataGuardedFileRead,
): ConfirmedBase | undefined {
  const confirmed = observer?.confirmed?.({
    outputHash,
    path,
    revision,
    ...(readBack === undefined ? {} : { readBack }),
  });
  return confirmed === false ? undefined : { type: "confirmed", outputHash, revision };
}

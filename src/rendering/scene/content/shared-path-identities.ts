import type { InkElementV1 } from "../../../domain/schema/public";

export interface SharedPathIdentity {
  readonly key: string;
  readonly signature: string;
  header?: WeakRef<InkElementV1> | undefined;
}

/** A stroke normally has a single retained shape. Allocate a map only for competing shapes. */
export class SharedPathIdentities {
  readonly #byPoints = new WeakMap<object, SharedPathIdentity | Map<string, SharedPathIdentity>>();

  public get(points: object, signature: string): SharedPathIdentity | undefined {
    const current = this.#byPoints.get(points);
    if (current instanceof Map) {
      return current.get(signature);
    }
    return current?.signature === signature ? current : undefined;
  }

  public set(points: object, identity: SharedPathIdentity): void {
    const current = this.#byPoints.get(points);
    if (current instanceof Map) {
      current.set(identity.signature, identity);
    } else if (current === undefined || current.signature === identity.signature) {
      this.#byPoints.set(points, identity);
    } else {
      this.#byPoints.set(
        points,
        new Map([
          [current.signature, current],
          [identity.signature, identity],
        ]),
      );
    }
  }

  public remove(points: object, identity: SharedPathIdentity): void {
    const current = this.#byPoints.get(points);
    if (current === identity) {
      this.#byPoints.delete(points);
    } else if (current instanceof Map && current.get(identity.signature) === identity) {
      current.delete(identity.signature);
      if (current.size === 0) {
        this.#byPoints.delete(points);
      }
    }
  }
}

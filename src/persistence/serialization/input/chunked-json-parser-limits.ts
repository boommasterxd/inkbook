import type { ChunkedJsonLimits } from "./chunked-json-limits";
import { ChunkedJsonParseError } from "./chunked-json-errors";
import { ParsedJsonProof } from "../../../domain/schema/parsed-json-proof";

export function validateChunkedJsonLimits(limits: ChunkedJsonLimits): ChunkedJsonLimits {
  return {
    maximumDepth: nonNegativeSafeInteger(limits.maximumDepth, "maximumDepth"),
    maximumContainerEntries: nonNegativeSafeInteger(
      limits.maximumContainerEntries,
      "maximumContainerEntries",
    ),
    maximumNodes: positiveSafeInteger(limits.maximumNodes, "maximumNodes"),
    maximumOutputCharacters: nonNegativeSafeInteger(
      limits.maximumOutputCharacters,
      "maximumOutputCharacters",
    ),
    maximumStringScratchCharacters: positiveSafeInteger(
      limits.maximumStringScratchCharacters,
      "maximumStringScratchCharacters",
    ),
  };
}

export function positiveSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
  return value;
}

function nonNegativeSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
  return value;
}

/** Account for limits and retain evidence for schema validation of the parsed tree. */
export class ChunkedJsonBudget {
  #nodes = 0;
  #maximumDepth = 1;
  #maximumContainerEntries = 0;
  #finiteNumbers = true;
  #outputCharacters = 0;

  public constructor(readonly limits: ChunkedJsonLimits) {}

  public proof(value: unknown): ParsedJsonProof {
    return ParsedJsonProof.fromParser(value, {
      finiteNumbers: this.#finiteNumbers,
      maximumContainerEntries: this.#maximumContainerEntries,
      maximumDepth: this.#maximumDepth,
      nodes: this.#nodes,
    });
  }

  public observeNumber(value: number): void {
    this.#finiteNumbers &&= Number.isFinite(value);
  }

  public checkDepth(depth: number, position: number): void {
    this.#maximumDepth = Math.max(this.#maximumDepth, depth);
    if (depth > this.limits.maximumDepth) {
      throw new ChunkedJsonParseError(
        "depth-limit-exceeded",
        position,
        "JSON nesting depth limit exceeded",
      );
    }
  }

  public countNode(position: number): void {
    this.#nodes += 1;
    if (this.#nodes > this.limits.maximumNodes) {
      throw new ChunkedJsonParseError("node-limit-exceeded", position, "JSON node limit exceeded");
    }
  }

  public reserveContainerEntry(entries: number, position: number): number {
    if (entries >= this.limits.maximumContainerEntries) {
      throw new ChunkedJsonParseError(
        "container-limit-exceeded",
        position,
        "JSON container entry limit exceeded",
      );
    }
    const next = entries + 1;
    this.#maximumContainerEntries = Math.max(this.#maximumContainerEntries, next);
    return next;
  }

  public addOutputCharacters(count: number, position: number): void {
    this.#outputCharacters += count;
    if (this.#outputCharacters > this.limits.maximumOutputCharacters) {
      throw new ChunkedJsonParseError(
        "output-limit-exceeded",
        position,
        "JSON output character limit exceeded",
      );
    }
  }
}

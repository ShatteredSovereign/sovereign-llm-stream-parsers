/**
 * Fail-closed argument checks for the public parse and flush entry points.
 *
 * Internal module: not exported from the package entry point.
 *
 * @packageDocumentation
 */

import type { StreamDecoder } from "./types.js";

/** Throw a TypeError naming `label` when `value` is not a string. */
function assertString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
}

/** Throw a TypeError when `chunk` is not a Uint8Array (or Buffer). */
export function assertChunk(chunk: unknown): asserts chunk is Uint8Array {
  if (!(chunk instanceof Uint8Array)) throw new TypeError("chunk must be a Uint8Array");
}

/** Throw a TypeError when `decoder` has no `decode` function. */
export function assertDecoder(decoder: unknown): asserts decoder is StreamDecoder {
  if (typeof decoder !== "object" || decoder === null) {
    throw new TypeError("decoder must be a TextDecoder-like object");
  }
  if (typeof (decoder as { decode?: unknown }).decode !== "function") {
    throw new TypeError("decoder must be a TextDecoder-like object");
  }
}

/** Validate the arguments of a chunk parse call. */
export function assertParseChunkArgs(chunk: unknown, buf: unknown, decoder: unknown): void {
  assertChunk(chunk);
  assertString(buf, "buf");
  assertDecoder(decoder);
}

/** Validate the arguments of a flush call. */
export function assertFlushArgs(buf: unknown, decoder: unknown): void {
  assertString(buf, "buf");
  assertDecoder(decoder);
}

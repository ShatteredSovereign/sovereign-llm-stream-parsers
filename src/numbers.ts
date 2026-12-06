/**
 * Reading numbers that a server controls.
 *
 * Internal module: not exported from the package entry point. JSON can carry
 * negative, fractional and (as `1e309`) infinite numbers, so every count or
 * index taken from a stream goes through here before it reaches a caller.
 *
 * @packageDocumentation
 */

/**
 * A token count from the stream as a whole number between 0 and
 * `Number.MAX_SAFE_INTEGER`, or `undefined` when the value is not a finite
 * number. Fractions are rounded down, negatives become 0.
 */
export function tokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value)));
}

/**
 * The tool call `index` to key a call by.
 *
 * A missing or non-numeric value is read as 0, which is how streams that
 * carry a single call without an index behave. A number that is not a
 * non-negative whole number (`-1`, `1.5`, `Infinity`) returns `null`: it
 * cannot name a call, and guessing one could merge two calls.
 */
export function toolCallIndex(value: unknown): number | null {
  if (typeof value !== "number") return 0;
  if (!Number.isSafeInteger(value) || value < 0) return null;
  // Adding 0 turns -0 into 0, so the index is the same key everywhere.
  return value + 0;
}

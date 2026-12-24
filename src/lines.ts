/**
 * `data:` line helpers shared by the OpenAI and Anthropic parsers.
 *
 * Internal module: not exported from the package entry point.
 *
 * @packageDocumentation
 */

import type { ParseOptions } from "./types.js";

/** True when `value` is a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Return the payload of a `data:` line with leading whitespace removed, or
 * `null` when the line is not a `data:` line (comments, `event:` lines, blanks).
 */
export function dataPayload(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  return trimmed.slice(5).replace(/^\s*/, "");
}

/**
 * Parse a `data:` payload as a JSON object.
 *
 * Returns the object, or `null` after reporting the skip through
 * `options.onSkippedLine`.
 */
export function parseJsonObject(
  payload: string,
  line: string,
  options: ParseOptions | undefined,
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    // Malformed JSON is expected on a lossy stream; it is reported, not thrown.
    options?.onSkippedLine?.({ line: line.trim(), reason: "invalid-json" });
    return null;
  }
  if (!isRecord(parsed)) {
    options?.onSkippedLine?.({ line: line.trim(), reason: "not-an-object" });
    return null;
  }
  return parsed;
}

/** A token count from the stream as a whole number between 0 and Number.MAX_SAFE_INTEGER, or undefined. */
export function tokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value)));
}

/** The tool call index to key a call by, or null for invalid negative/fractional/unsafe numbers. */
export function toolCallIndex(value: unknown): number | null {
  if (typeof value !== "number") return 0;
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value + 0;
}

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

/**
 * Types shared by every parser in this package.
 *
 * @packageDocumentation
 */

/**
 * The part of `TextDecoder` these parsers use.
 *
 * Any `TextDecoder` instance satisfies it. Declaring the shape here keeps the
 * public types independent of whichever global `TextDecoder` typings the
 * consumer's TypeScript setup provides.
 */
export interface StreamDecoder {
  /**
   * Decode bytes to text. Called with `{ stream: true }` while the stream is
   * open, and with no arguments to flush at the end.
   */
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

/**
 * The result of parsing one chunk: the events found, and the text to pass back
 * in as `buf` on the next call.
 */
export interface ParseResult<E> {
  /** Events completed by this chunk, in stream order. */
  events: E[];
  /** Leftover text from an incomplete last line. Pass it to the next call. */
  newBuf: string;
}

/** Why a `data:` line was skipped instead of becoming an event. */
export type SkipReason =
  /** The payload is not valid JSON. */
  | "invalid-json"
  /** The payload is valid JSON but not an object (for example `null` or `5`). */
  | "not-an-object"
  /** The payload nests objects or arrays deeper than 64 levels. */
  | "too-deep"
  /**
   * The `data:` line contains a raw C0 control character other than tab, or a
   * DEL. The line is dropped without being parsed. Escaped controls inside
   * JSON strings (`\u0000`) stay plain data.
   */
  | "invalid-control"
  /** (Anthropic, Responses) The object has no non-empty string `type` field. */
  | "missing-type"
  /**
   * (OpenAI) A `tool_calls` entry has a numeric `index` that is not a
   * non-negative whole number. Only that entry is skipped.
   */
  | "invalid-tool-call-index"
  /**
   * (OpenAI) The line carried a choice other than choice 0, which happens
   * when the request asked for `n > 1`. Reported once per line. Choice 0 is
   * still read when the line has it, and the line's `usage` is still read.
   */
  | "non-primary-choice"
  /** The line is longer than `ParseOptions.maxLineLength`. It was dropped without being parsed. */
  | "line-too-long";

/** A line, or an entry inside a `data:` line, that a parser skipped. */
export interface SkippedLine {
  /**
   * The raw line, trimmed. For `"line-too-long"` it is only the first 200
   * characters of the line.
   */
  line: string;
  /** Why it was skipped. */
  reason: SkipReason;
}

/** Options accepted by every parse and flush function. */
export interface ParseOptions {
  /**
   * Called once for each `data:` line that is skipped, and once for each
   * line that is too long. Blank lines, comments and non-`data:` lines are
   * normal SSE framing and are not reported.
   *
   * An exception thrown by the callback propagates to the caller.
   */
  onSkippedLine?: (skipped: SkippedLine) => void;
  /**
   * The longest line to accept, in characters (UTF-16 code units, as
   * `String.length` counts them), not counting the newline. Default: 8 MiB
   * (`8 * 1024 * 1024`). Pass `Infinity` to turn the limit off.
   *
   * A longer line is dropped without being parsed and reported once through
   * `onSkippedLine` with the reason `"line-too-long"`, however the stream is
   * cut into chunks. While such a line is still arriving, `newBuf` holds at
   * most `maxLineLength + 1` characters, so memory stays bounded even if a
   * server never sends a newline. Use the same value for every call on one
   * stream, flush included.
   *
   * @throws RangeError when the value is below 1 or not a number.
   */
  maxLineLength?: number | undefined;
}

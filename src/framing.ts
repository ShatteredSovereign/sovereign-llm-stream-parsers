/**
 * Turns decoded stream text into complete lines, within a memory limit.
 *
 * Internal module: not exported from the package entry point. It owns every
 * decision about where a line ends and what happens to a line that is too
 * long, so the provider parsers only ever see whole lines of bounded size.
 *
 * @packageDocumentation
 */

import type { ParseOptions, StreamDecoder } from "./types.js";

/** Default for `ParseOptions.maxLineLength`, in characters. */
export const DEFAULT_MAX_LINE_LENGTH = 8 * 1024 * 1024;

/** How much of an over-long line is quoted in the `onSkippedLine` report. */
const OVERFLOW_PREVIEW_LENGTH = 200;

/** Complete lines found so far, and the text of the line still being received. */
interface Framed {
  lines: string[];
  newBuf: string;
}

/** The limit for this call: `options.maxLineLength`, or the default. */
function lineLimit(options: ParseOptions | undefined): number {
  const limit = options?.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
  // Rejecting NaN and non-positive values up front is simpler than defining what they would mean mid-stream.
  if (!(limit >= 1)) throw new RangeError(`maxLineLength must be at least 1, got ${String(limit)}`);
  return limit;
}

/** Report an over-long line (once), quoting only its start. */
function reportTooLong(line: string, options: ParseOptions | undefined): void {
  const preview = line.slice(0, OVERFLOW_PREVIEW_LENGTH).trim();
  options?.onSkippedLine?.({ line: preview, reason: "line-too-long" });
}

/**
 * Split `text` onto the leftover `buf`.
 *
 * A line longer than `limit` is reported and dropped, whichever way the
 * stream was cut into chunks. While one is still arriving, the leftover is
 * its first `limit + 1` characters: that length (more than `limit`) is the
 * only state needed to keep discarding input up to the next newline, so a
 * forged `data:` line hidden inside the dropped tail can never be parsed.
 */
function frame(buf: string, text: string, limit: number, options: ParseOptions | undefined): Framed {
  const lines: string[] = [];
  let pending = buf;
  let rest = text;

  if (pending.length > limit) {
    const newline = rest.indexOf("\n");
    if (newline === -1) return { lines, newBuf: pending };
    pending = "";
    rest = rest.slice(newline + 1);
  }

  let start = 0;
  for (let newline = rest.indexOf("\n"); newline !== -1; newline = rest.indexOf("\n", start)) {
    // Only the first line of a call can have a leftover to join.
    const line = pending + rest.slice(start, newline);
    pending = "";
    start = newline + 1;
    if (line.length > limit) reportTooLong(line, options);
    else lines.push(line);
  }

  // The leftover is only appended to here and never searched again; see the note on `splitChunk`.
  const tail = pending + rest.slice(start);
  if (tail.length <= limit) return { lines, newBuf: tail };
  reportTooLong(tail, options);
  return { lines, newBuf: tail.slice(0, limit + 1) };
}

/**
 * Decode `chunk`, join it to the leftover text, and split off the complete
 * lines. The incomplete last line is returned as `newBuf`.
 *
 * Only the newly decoded text is searched for a newline. Searching
 * `buf + text` instead would rescan, and make the engine flatten, the whole
 * leftover on every call, which is quadratic for one long line that arrives
 * in many small chunks.
 */
export function splitChunk(
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): Framed {
  // Validate before decoding: decoding consumes the bytes, and a rejected call must leave the decoder untouched.
  const limit = lineLimit(options);
  return frame(buf, decoder.decode(chunk, { stream: true }), limit, options);
}

/**
 * Flush the decoder and return every remaining line, treating the end of the
 * stream as the end of the last line. The tail of an over-long line that was
 * already reported is dropped.
 */
export function drainTail(buf: string, decoder: StreamDecoder, options?: ParseOptions): string[] {
  const limit = lineLimit(options);
  const { lines, newBuf } = frame(buf, decoder.decode(), limit, options);
  if (newBuf.length <= limit) lines.push(newBuf);
  return lines;
}

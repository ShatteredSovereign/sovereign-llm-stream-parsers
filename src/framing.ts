/**
 * Turns decoded stream text into complete lines, within a memory limit.
 *
 * Internal module: not exported from the package entry point. It owns every
 * decision about where a line ends and what happens to a line that is too
 * long, so the provider parsers only ever see whole lines of bounded size.
 *
 * @packageDocumentation
 */

import { assertFlushArgs, assertParseChunkArgs } from "./parseGuard.js";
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
 * A finder for the next line terminator in `text`: LF or CR, whichever comes
 * first at or after a given offset.
 *
 * The server-sent events specification ends a line with LF, CRLF or a lone
 * CR. Treating each of LF and CR as a terminator covers all three: the LF of a
 * CRLF pair just ends an empty line, which the parsers ignore. The position of
 * the next LF and the next CR are each remembered and searched again only once
 * the scan has passed them, so text with no CR at all is scanned once, not once
 * per line.
 */
function terminatorFinder(text: string): (from: number) => number {
  let lf = text.indexOf("\n");
  let cr = text.indexOf("\r");
  return (from) => {
    if (lf !== -1 && lf < from) lf = text.indexOf("\n", from);
    if (cr !== -1 && cr < from) cr = text.indexOf("\r", from);
    if (lf === -1) return cr;
    if (cr === -1) return lf;
    return Math.min(lf, cr);
  };
}

/**
 * Split `text` onto the leftover `buf`.
 *
 * A line longer than `limit` is reported and dropped, whichever way the
 * stream was cut into chunks. While one is still arriving, the leftover is
 * its first `limit + 1` characters: that length (more than `limit`) is the
 * only state needed to keep discarding input up to the next line terminator, so
 * a forged `data:` line hidden inside the dropped tail can never be parsed.
 */
function frame(buf: string, text: string, limit: number, options: ParseOptions | undefined): Framed {
  const lines: string[] = [];
  let pending = buf;
  let rest = text;

  if (pending.length > limit) {
    const terminator = terminatorFinder(rest)(0);
    if (terminator === -1) return { lines, newBuf: pending };
    pending = "";
    rest = rest.slice(terminator + 1);
  }

  const nextTerminator = terminatorFinder(rest);
  let start = 0;
  for (let end = nextTerminator(0); end !== -1; end = nextTerminator(start)) {
    // Only the first line of a call can have a leftover to join.
    const line = pending + rest.slice(start, end);
    pending = "";
    start = end + 1;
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
  assertParseChunkArgs(chunk, buf, decoder);
  const limit = lineLimit(options);
  return frame(buf, decoder.decode(chunk, { stream: true }), limit, options);
}

/**
 * Flush the decoder and return every remaining line, treating the end of the
 * stream as the end of the last line. The tail of an over-long line that was
 * already reported is dropped.
 */
export function drainTail(buf: string, decoder: StreamDecoder, options?: ParseOptions): string[] {
  assertFlushArgs(buf, decoder);
  const limit = lineLimit(options);
  const { lines, newBuf } = frame(buf, decoder.decode(), limit, options);
  if (newBuf.length <= limit) lines.push(newBuf);
  return lines;
}

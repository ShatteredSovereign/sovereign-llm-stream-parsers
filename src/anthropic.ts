/**
 * Parser for the Anthropic Messages API streaming format.
 *
 * On the wire each event is an `event:` line followed by a `data:` line whose
 * JSON carries a `type` field. The `type` inside the JSON identifies the event,
 * so `event:` lines are ignored:
 *
 * ```text
 * event: content_block_delta
 * data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}
 * ```
 *
 * @packageDocumentation
 */

import { drainTail, splitChunk } from "./framing.js";
import { dataPayload, parseJsonObject } from "./lines.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";

/** Kinds of content block an Anthropic response can contain. */
export type AnthropicBlockType = "text" | "thinking" | "redacted_thinking" | "tool_use";

/** The `delta` payload of a `content_block_delta` event. */
export type AnthropicDelta =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "signature_delta"; signature: string }
  | { type: "input_json_delta"; partial_json: string };

/** Usage counters reported by `message_start`. */
export interface AnthropicStartUsage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}

/**
 * Any event produced by {@link parseAnthropicSseChunk}.
 *
 * The parser checks that the JSON is an object with a string `type`. It does
 * not validate the rest of the shape.
 */
export type AnthropicSseEvent =
  | { type: "message_start"; message?: { usage?: AnthropicStartUsage } }
  | {
      type: "content_block_start";
      index: number;
      content_block: { type: AnthropicBlockType; id?: string; name?: string; data?: string };
    }
  | { type: "content_block_delta"; index: number; delta: AnthropicDelta }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; usage?: { output_tokens?: number }; delta?: { stop_reason?: string } }
  | { type: "message_stop" }
  | { type: "error"; error?: { type?: string; message?: string } };

/**
 * Parse a single Anthropic `data:` line into an event.
 *
 * Returns `null` for lines that are not `data:` lines, for `[DONE]` and empty
 * payloads, and for payloads that are not a JSON object with a string `type`.
 * Skipped `data:` lines are reported through `options.onSkippedLine`.
 *
 * @param line - One line of the stream, without its newline.
 * @param options - Optional hooks.
 * @returns The event, or `null` when the line yields none.
 */
export function parseAnthropicSseLine(
  line: string,
  options?: ParseOptions,
): AnthropicSseEvent | null {
  const payload = dataPayload(line);
  if (!payload || payload === "[DONE]") return null;
  const obj = parseJsonObject(payload, line, options);
  if (!obj) return null;
  if (typeof obj["type"] !== "string") {
    options?.onSkippedLine?.({ line: line.trim(), reason: "missing-type" });
    return null;
  }
  return obj as unknown as AnthropicSseEvent;
}

/** Convert complete lines to events. */
function eventsFromLines(lines: string[], options: ParseOptions | undefined): AnthropicSseEvent[] {
  const events: AnthropicSseEvent[] = [];
  for (const line of lines) {
    const event = parseAnthropicSseLine(line, options);
    if (event) events.push(event);
  }
  return events;
}

/**
 * Parse one raw chunk of an Anthropic SSE stream into events.
 *
 * Uses the same buffering contract as `parseOpenAiSseChunk`: keep one decoder
 * per stream and pass `newBuf` back in on the next call.
 *
 * @param chunk - Raw bytes from the response body.
 * @param buf - Leftover text from the previous call (`""` for the first call).
 * @param decoder - The same decoder instance for every call on one stream.
 * @param options - Optional hooks.
 * @returns The events completed by this chunk and the new leftover text.
 */
export function parseAnthropicSseChunk(
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): ParseResult<AnthropicSseEvent> {
  const { lines, newBuf } = splitChunk(chunk, buf, decoder, options);
  return { events: eventsFromLines(lines, options), newBuf };
}

/**
 * Finish an Anthropic stream: flush the decoder and parse whatever is left in
 * `buf`, treating the end of the stream as the end of the last line.
 *
 * Call it once, after the last chunk. Do not reuse `buf` or the decoder
 * afterwards.
 *
 * @param buf - The `newBuf` returned by the last {@link parseAnthropicSseChunk} call.
 * @param decoder - The decoder used for the stream.
 * @param options - Optional hooks.
 * @returns The events found in the remaining text (often none).
 */
export function flushAnthropicSse(
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): AnthropicSseEvent[] {
  return eventsFromLines(drainTail(buf, decoder, options), options);
}

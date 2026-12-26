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
import { dataLinePayload, parseJsonObject } from "./lines.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";

/** Content block types the API documents. */
export type KnownAnthropicBlockType =
  | "text"
  | "thinking"
  | "redacted_thinking"
  | "tool_use"
  | "server_tool_use"
  | "web_search_tool_result";

/**
 * Kinds of content block an Anthropic response can contain.
 *
 * The API adds block types over time (the `*_tool_result` blocks of its
 * server tools, for one), so any string is allowed. Compare with the known
 * names and ignore the rest.
 */
export type AnthropicBlockType = KnownAnthropicBlockType | (string & Record<never, never>);

/**
 * The block sent by `content_block_start`.
 *
 * Which fields are present depends on `type`: `text` blocks start with
 * `text` (usually empty), `thinking` with `thinking`, `tool_use` and
 * `server_tool_use` with `id` and `name` (their `input` arrives later as
 * `input_json_delta` fragments), and `redacted_thinking` with `data`. Other
 * fields of a block are typed `unknown`.
 */
export interface AnthropicContentBlock {
  type: AnthropicBlockType;
  id?: string;
  name?: string;
  data?: string;
  text?: string;
  thinking?: string;
  signature?: string;
  /** Fields this package does not model, such as `input` and `content`. */
  [field: string]: unknown;
}

/** The `delta` payload of a `content_block_delta` event. */
export type AnthropicDelta =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "signature_delta"; signature: string }
  | { type: "input_json_delta"; partial_json: string }
  | { type: "citations_delta"; citation: Record<string, unknown> };

/** Usage counters reported by `message_start`. */
export interface AnthropicStartUsage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}

/** The `delta` of a `message_delta` event. */
export interface AnthropicMessageDelta {
  /** Why the model stopped (`"end_turn"`, `"max_tokens"`, `"tool_use"`, `"stop_sequence"`, `"refusal"`, ...), or `null` while it has not. */
  stop_reason?: string | null;
  /** The stop sequence that matched, when `stop_reason` is `"stop_sequence"`. */
  stop_sequence?: string | null;
}

/**
 * Any event produced by {@link parseAnthropicSseChunk}.
 *
 * The parser checks that the JSON is an object with a string `type`. It does
 * not validate the rest of the shape.
 *
 * The union lists the events the API documents, but the stream can carry
 * others: the API reserves the right to add event types. Such an event reaches
 * you unchanged at runtime, so a `switch` over `type` needs a `default` that
 * ignores it. Do not end the `switch` with an assertion that the remaining
 * type is `never`; that turns a harmless new event into a thrown error. The
 * `ping` event is the one that does appear in ordinary streams: the API
 * sends it at any point, often before the first delta.
 */
export type AnthropicSseEvent =
  | { type: "message_start"; message?: { usage?: AnthropicStartUsage } }
  | { type: "content_block_start"; index: number; content_block: AnthropicContentBlock }
  | { type: "content_block_delta"; index: number; delta: AnthropicDelta }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; usage?: { output_tokens?: number }; delta?: AnthropicMessageDelta }
  | { type: "message_stop" }
  | { type: "ping" }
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
  const payload = dataLinePayload(line, options);
  if (!payload || payload === "[DONE]") return null;
  const obj = parseJsonObject(payload, line, options);
  if (!obj) return null;
  if (!isAnthropicEvent(obj)) {
    options?.onSkippedLine?.({ line: line.trim(), reason: "missing-type" });
    return null;
  }
  return obj;
}

/** Narrow a parsed JSON object with a string `type` field to an Anthropic SSE event. */
function isAnthropicEvent(obj: Record<string, unknown>): obj is Record<string, unknown> & AnthropicSseEvent {
  return typeof obj["type"] === "string";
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

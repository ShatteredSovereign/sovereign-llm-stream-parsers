/**
 * Parser for the OpenAI and xAI (Grok) Responses API streaming format
 * (`POST /v1/responses` with `stream: true`).
 *
 * On the wire each event is an `event:` line followed by a `data:` line whose
 * JSON carries a `type` field. Core semantic events are parsed into typed
 * shapes with normalized usage counts; any other valid event with a string
 * `type` is preserved as a typed `"unknown"` passthrough so future server tools,
 * annotations or compaction events are never silently dropped.
 *
 * @packageDocumentation
 */

import { drainTail, splitChunk } from "./framing.js";
import { dataPayload, isRecord, parseJsonObject } from "./lines.js";
import { tokenCount } from "./numbers.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";

/** Normalized token usage extracted from a terminal Responses API event. */
export interface ResponsesUsage {
  /** Input tokens billed. */
  inputTokens: number;
  /** Output tokens billed. */
  outputTokens: number;
  /** Total tokens billed. */
  totalTokens: number;
  /** Input tokens served from cache, when reported. */
  cachedTokens?: number;
  /** Output tokens used for reasoning, when reported. */
  reasoningTokens?: number;
}

/** An item inside `response.output` or an `output_item` event. */
export interface ResponsesOutputItem {
  /** Item kind (for example `"message"`, `"function_call"`, `"reasoning"`). */
  type?: string;
  /** Output item identifier. */
  id?: string;
  /** Tool call identifier (for `"function_call"` items). */
  call_id?: string;
  /** Function name (for `"function_call"` items). */
  name?: string;
  /** Serialized JSON arguments (for `"function_call"` items). */
  arguments?: string;
  /** Item lifecycle status (`"in_progress"`, `"completed"`, `"incomplete"`). */
  status?: string;
  /** Additional provider fields such as `encrypted_content` on reasoning items. */
  [field: string]: unknown;
}

/**
 * The `response` object carried by lifecycle events (`response.created`,
 * `response.completed`, etc.). Preserved as sent so callers can read encrypted
 * reasoning items or provider metadata for multi-turn requests.
 */
export interface ResponsesObject {
  /** Unique response identifier. */
  id?: string;
  /** Lifecycle status (`"queued"`, `"in_progress"`, `"completed"`, `"incomplete"`, `"failed"`). */
  status?: string;
  /** Completed output items, including `message`, `function_call` and `reasoning` items. */
  output?: ResponsesOutputItem[];
  /** Raw usage payload as sent by the server. */
  usage?: Record<string, unknown>;
  /** Additional provider fields. */
  [field: string]: unknown;
}

/** Base metadata shared by Responses API events. */
export interface ResponsesEventBase {
  /** Monotonic sequence number assigned by the server, when present. */
  sequence_number?: number;
}

/** Lifecycle event emitted as a response starts, progresses, or finishes. */
export interface ResponsesLifecycleEvent extends ResponsesEventBase {
  type:
    | "response.created"
    | "response.queued"
    | "response.in_progress"
    | "response.completed"
    | "response.incomplete"
    | "response.failed";
  /** The full response payload from the server, when present. */
  response?: ResponsesObject;
  /** Normalized token usage extracted from `response.usage`, when present. */
  usage?: ResponsesUsage;
}

/** Incremental output text fragment. */
export interface ResponsesOutputTextDelta extends ResponsesEventBase {
  type: "response.output_text.delta";
  /** Text fragment to append. */
  delta: string;
  /** Identifier of the output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content part index, when present. */
  content_index?: number;
}

/** Complete output text for one content part. */
export interface ResponsesOutputTextDone extends ResponsesEventBase {
  type: "response.output_text.done";
  /** Complete text string. */
  text: string;
  /** Identifier of the output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content part index, when present. */
  content_index?: number;
}

/** Incremental refusal text fragment. */
export interface ResponsesRefusalDelta extends ResponsesEventBase {
  type: "response.refusal.delta";
  /** Refusal text fragment. */
  delta: string;
  /** Identifier of the output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content part index, when present. */
  content_index?: number;
}

/** Complete refusal text for one content part. */
export interface ResponsesRefusalDone extends ResponsesEventBase {
  type: "response.refusal.done";
  /** Complete refusal text. */
  refusal: string;
  /** Identifier of the output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content part index, when present. */
  content_index?: number;
}

/** Output item lifecycle event (`added` or `done`). */
export interface ResponsesOutputItemEvent extends ResponsesEventBase {
  type: "response.output_item.added" | "response.output_item.done";
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** The output item payload, when present. */
  item?: ResponsesOutputItem;
}

/** Content part lifecycle event (`added` or `done`). */
export interface ResponsesContentPartEvent extends ResponsesEventBase {
  type: "response.content_part.added" | "response.content_part.done";
  /** Identifier of the output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content part index, when present. */
  content_index?: number;
  /** The content part payload, when present. */
  part?: Record<string, unknown>;
}

/** Incremental JSON arguments fragment for a function call item. */
export interface ResponsesFunctionCallArgumentsDelta extends ResponsesEventBase {
  type: "response.function_call_arguments.delta";
  /** JSON arguments fragment to append. */
  delta: string;
  /** Identifier of the function call output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
}

/** Finalized JSON arguments for a function call item. */
export interface ResponsesFunctionCallArgumentsDone extends ResponsesEventBase {
  type: "response.function_call_arguments.done";
  /** Complete JSON arguments string. */
  arguments: string;
  /** Function name, when sent on the done event. */
  name?: string;
  /** Identifier of the function call output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
}

/** Incremental reasoning summary text fragment. */
export interface ResponsesReasoningSummaryTextDelta extends ResponsesEventBase {
  type: "response.reasoning_summary_text.delta";
  /** Summary text fragment. */
  delta: string;
  /** Identifier of the reasoning output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based summary index, when present. */
  summary_index?: number;
}

/** Complete reasoning summary text. */
export interface ResponsesReasoningSummaryTextDone extends ResponsesEventBase {
  type: "response.reasoning_summary_text.done";
  /** Complete summary text. */
  text: string;
  /** Identifier of the reasoning output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based summary index, when present. */
  summary_index?: number;
}

/** Incremental raw reasoning text fragment. */
export interface ResponsesReasoningTextDelta extends ResponsesEventBase {
  type: "response.reasoning_text.delta";
  /** Reasoning text fragment. */
  delta: string;
  /** Identifier of the reasoning output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content index, when present. */
  content_index?: number;
}

/** Complete raw reasoning text. */
export interface ResponsesReasoningTextDone extends ResponsesEventBase {
  type: "response.reasoning_text.done";
  /** Complete reasoning text. */
  text: string;
  /** Identifier of the reasoning output item, when present. */
  item_id?: string;
  /** Zero-based index in `response.output`, when present. */
  output_index?: number;
  /** Zero-based content index, when present. */
  content_index?: number;
}

/** An in-stream error reported by the Responses API. */
export interface ResponsesErrorEvent extends ResponsesEventBase {
  type: "error";
  /** Error message, when provided. */
  message?: string;
  /** Error code, when it is a string or finite number. */
  code?: string | number;
  /** Parameter name associated with the error, when provided. */
  param?: string | null;
  /** Provider error type, when provided. */
  errorType?: string;
}

/**
 * Forward-compatible passthrough for any other valid Responses API event with a
 * string `type` (such as built-in server tools, annotations, or future events).
 */
export interface ResponsesUnknownEvent extends ResponsesEventBase {
  type: "unknown";
  /** The wire `type` string from the server. */
  eventType: string;
  /** The original parsed JSON object. */
  raw: Record<string, unknown>;
}

/** Any event produced by {@link parseResponsesSseChunk} or {@link parseResponsesSseLine}. */
export type ResponsesSseEvent =
  | ResponsesLifecycleEvent
  | ResponsesOutputTextDelta
  | ResponsesOutputTextDone
  | ResponsesRefusalDelta
  | ResponsesRefusalDone
  | ResponsesOutputItemEvent
  | ResponsesContentPartEvent
  | ResponsesFunctionCallArgumentsDelta
  | ResponsesFunctionCallArgumentsDone
  | ResponsesReasoningSummaryTextDelta
  | ResponsesReasoningSummaryTextDone
  | ResponsesReasoningTextDelta
  | ResponsesReasoningTextDone
  | ResponsesErrorEvent
  | ResponsesUnknownEvent;

/** Read a non-negative safe integer field, or undefined. */
function optIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Read a string field, or undefined. */
function optString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Extract `sequence_number` when it is a non-negative safe integer. */
function seqMeta(obj: Record<string, unknown>): ResponsesEventBase {
  const seq = optIndex(obj["sequence_number"]);
  return seq !== undefined ? { sequence_number: seq } : {};
}

/** Extract common item/output/content addressing fields. */
function itemAddress(obj: Record<string, unknown>): {
  item_id?: string;
  output_index?: number;
  content_index?: number;
} {
  const itemId = optString(obj["item_id"]);
  const outputIndex = optIndex(obj["output_index"]);
  const contentIndex = optIndex(obj["content_index"]);
  return {
    ...(itemId !== undefined ? { item_id: itemId } : {}),
    ...(outputIndex !== undefined ? { output_index: outputIndex } : {}),
    ...(contentIndex !== undefined ? { content_index: contentIndex } : {}),
  };
}

/** Normalize a Responses API `usage` object. */
function extractUsage(usage: Record<string, unknown>): ResponsesUsage {
  const inputDetails = isRecord(usage["input_tokens_details"]) ? usage["input_tokens_details"] : {};
  const outputDetails = isRecord(usage["output_tokens_details"])
    ? usage["output_tokens_details"]
    : {};
  const cachedTokens = tokenCount(inputDetails["cached_tokens"]);
  const reasoningTokens = tokenCount(outputDetails["reasoning_tokens"]);
  const inputTokens = tokenCount(usage["input_tokens"]) ?? 0;
  const outputTokens = tokenCount(usage["output_tokens"]) ?? 0;
  const totalTokens = tokenCount(usage["total_tokens"]) ?? inputTokens + outputTokens;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

/** Build a lifecycle event, preserving `response` and normalizing `response.usage`. */
function buildLifecycle(
  type: ResponsesLifecycleEvent["type"],
  obj: Record<string, unknown>,
): ResponsesLifecycleEvent {
  const response = isRecord(obj["response"]) ? (obj["response"] as ResponsesObject) : undefined;
  const usage = response && isRecord(response["usage"]) ? extractUsage(response["usage"]) : undefined;
  return {
    type,
    ...seqMeta(obj),
    ...(response !== undefined ? { response } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
}

/** Build a Responses API error event from either flat or nested `error` fields. */
function buildError(obj: Record<string, unknown>): ResponsesErrorEvent {
  const src = isRecord(obj["error"]) ? obj["error"] : obj;
  const message = optString(src["message"]);
  const errorType = optString(src["type"]);
  const code = src["code"];
  const hasCode = typeof code === "string" || (typeof code === "number" && Number.isFinite(code));
  const param = src["param"];
  const hasParam = typeof param === "string" || param === null;
  return {
    type: "error",
    ...seqMeta(obj),
    ...(message !== undefined ? { message } : {}),
    ...(hasCode ? { code } : {}),
    ...(hasParam ? { param } : {}),
    ...(errorType !== undefined && errorType !== "error" ? { errorType } : {}),
  };
}

/** Build reasoning summary events (`delta` or `done`). */
function buildReasoningSummary(
  type: "response.reasoning_summary_text.delta" | "response.reasoning_summary_text.done",
  obj: Record<string, unknown>,
): ResponsesReasoningSummaryTextDelta | ResponsesReasoningSummaryTextDone {
  const itemId = optString(obj["item_id"]);
  const outputIndex = optIndex(obj["output_index"]);
  const summaryIndex = optIndex(obj["summary_index"]);
  const base = {
    ...seqMeta(obj),
    ...(itemId !== undefined ? { item_id: itemId } : {}),
    ...(outputIndex !== undefined ? { output_index: outputIndex } : {}),
    ...(summaryIndex !== undefined ? { summary_index: summaryIndex } : {}),
  };
  if (type === "response.reasoning_summary_text.delta") {
    return { type, delta: optString(obj["delta"]) ?? "", ...base };
  }
  return { type, text: optString(obj["text"]) ?? "", ...base };
}

/** Build function call argument events (`delta` or `done`). */
function buildFnArgs(
  type: "response.function_call_arguments.delta" | "response.function_call_arguments.done",
  obj: Record<string, unknown>,
): ResponsesFunctionCallArgumentsDelta | ResponsesFunctionCallArgumentsDone {
  const itemId = optString(obj["item_id"]);
  const outputIndex = optIndex(obj["output_index"]);
  const base = {
    ...seqMeta(obj),
    ...(itemId !== undefined ? { item_id: itemId } : {}),
    ...(outputIndex !== undefined ? { output_index: outputIndex } : {}),
  };
  if (type === "response.function_call_arguments.delta") {
    return { type, delta: optString(obj["delta"]) ?? "", ...base };
  }
  const name = optString(obj["name"]);
  return {
    type,
    arguments: optString(obj["arguments"]) ?? "",
    ...(name !== undefined ? { name } : {}),
    ...base,
  };
}

/** Table of typed constructors for first-class Responses API event types. */
const EVENT_BUILDERS: Record<string, (obj: Record<string, unknown>) => ResponsesSseEvent> = {
  "response.created": (o) => buildLifecycle("response.created", o),
  "response.queued": (o) => buildLifecycle("response.queued", o),
  "response.in_progress": (o) => buildLifecycle("response.in_progress", o),
  "response.completed": (o) => buildLifecycle("response.completed", o),
  "response.incomplete": (o) => buildLifecycle("response.incomplete", o),
  "response.failed": (o) => buildLifecycle("response.failed", o),
  "response.output_text.delta": (o) => ({
    type: "response.output_text.delta",
    delta: optString(o["delta"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  "response.output_text.done": (o) => ({
    type: "response.output_text.done",
    text: optString(o["text"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  "response.refusal.delta": (o) => ({
    type: "response.refusal.delta",
    delta: optString(o["delta"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  "response.refusal.done": (o) => ({
    type: "response.refusal.done",
    refusal: optString(o["refusal"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  "response.output_item.added": (o) => {
    const outputIndex = optIndex(o["output_index"]);
    const item = isRecord(o["item"]) ? (o["item"] as ResponsesOutputItem) : undefined;
    return {
      type: "response.output_item.added",
      ...seqMeta(o),
      ...(outputIndex !== undefined ? { output_index: outputIndex } : {}),
      ...(item !== undefined ? { item } : {}),
    };
  },
  "response.output_item.done": (o) => {
    const outputIndex = optIndex(o["output_index"]);
    const item = isRecord(o["item"]) ? (o["item"] as ResponsesOutputItem) : undefined;
    return {
      type: "response.output_item.done",
      ...seqMeta(o),
      ...(outputIndex !== undefined ? { output_index: outputIndex } : {}),
      ...(item !== undefined ? { item } : {}),
    };
  },
  "response.content_part.added": (o) => {
    const part = isRecord(o["part"]) ? o["part"] : undefined;
    return {
      type: "response.content_part.added",
      ...seqMeta(o),
      ...itemAddress(o),
      ...(part !== undefined ? { part } : {}),
    };
  },
  "response.content_part.done": (o) => {
    const part = isRecord(o["part"]) ? o["part"] : undefined;
    return {
      type: "response.content_part.done",
      ...seqMeta(o),
      ...itemAddress(o),
      ...(part !== undefined ? { part } : {}),
    };
  },
  "response.function_call_arguments.delta": (o) =>
    buildFnArgs("response.function_call_arguments.delta", o),
  "response.function_call_arguments.done": (o) =>
    buildFnArgs("response.function_call_arguments.done", o),
  "response.reasoning_summary_text.delta": (o) =>
    buildReasoningSummary("response.reasoning_summary_text.delta", o),
  "response.reasoning_summary_text.done": (o) =>
    buildReasoningSummary("response.reasoning_summary_text.done", o),
  "response.reasoning_text.delta": (o) => ({
    type: "response.reasoning_text.delta",
    delta: optString(o["delta"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  "response.reasoning_text.done": (o) => ({
    type: "response.reasoning_text.done",
    text: optString(o["text"]) ?? "",
    ...seqMeta(o),
    ...itemAddress(o),
  }),
  error: (o) => buildError(o),
};

/**
 * Parse a single Responses API `data:` line into a typed event.
 *
 * Returns `null` for lines that are not `data:` lines, for `[DONE]` and empty
 * payloads, and for payloads that are not a JSON object with a non-empty string
 * `type`. Skipped `data:` lines are reported through `options.onSkippedLine`.
 *
 * @param line - One line of the stream, without its newline.
 * @param options - Optional hooks.
 * @returns The event, or `null` when the line yields none.
 */
export function parseResponsesSseLine(
  line: string,
  options?: ParseOptions,
): ResponsesSseEvent | null {
  const payload = dataPayload(line);
  if (!payload || payload === "[DONE]") return null;
  const obj = parseJsonObject(payload, line, options);
  if (!obj) return null;
  const eventType = obj["type"];
  if (typeof eventType !== "string" || eventType === "") {
    options?.onSkippedLine?.({ line: line.trim(), reason: "missing-type" });
    return null;
  }
  const builder = Object.hasOwn(EVENT_BUILDERS, eventType) ? EVENT_BUILDERS[eventType] : undefined;
  if (builder) return builder(obj);
  return {
    type: "unknown",
    eventType,
    raw: obj,
    ...seqMeta(obj),
  };
}

/** Convert complete lines to events. */
function eventsFromLines(
  lines: string[],
  options: ParseOptions | undefined,
): ResponsesSseEvent[] {
  const events: ResponsesSseEvent[] = [];
  for (const line of lines) {
    const event = parseResponsesSseLine(line, options);
    if (event) events.push(event);
  }
  return events;
}

/**
 * Parse one raw chunk of an OpenAI / xAI Responses API SSE stream into events.
 *
 * Uses the same buffering contract as {@link parseOpenAiSseChunk}: keep one
 * decoder per stream and pass `newBuf` back in on the next call.
 *
 * @param chunk - Raw bytes from the response body.
 * @param buf - Leftover text from the previous call (`""` for the first call).
 * @param decoder - The same decoder instance for every call on one stream.
 * @param options - Optional hooks.
 * @returns The events completed by this chunk and the new leftover text.
 */
export function parseResponsesSseChunk(
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): ParseResult<ResponsesSseEvent> {
  const { lines, newBuf } = splitChunk(chunk, buf, decoder, options);
  return { events: eventsFromLines(lines, options), newBuf };
}

/**
 * Finish a Responses API stream: flush the decoder and parse whatever is left
 * in `buf`, treating the end of the stream as the end of the last line.
 *
 * Call it once, after the last chunk. Do not reuse `buf` or the decoder
 * afterwards.
 *
 * @param buf - The `newBuf` returned by the last {@link parseResponsesSseChunk} call.
 * @param decoder - The decoder used for the stream.
 * @param options - Optional hooks.
 * @returns The events found in the remaining text (often none).
 */
export function flushResponsesSse(
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): ResponsesSseEvent[] {
  return eventsFromLines(drainTail(buf, decoder, options), options);
}

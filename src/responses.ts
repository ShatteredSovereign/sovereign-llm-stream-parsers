/**
 * Parser for the OpenAI Responses API streaming format.
 *
 * @packageDocumentation
 */

import { drainTail, splitChunk } from "./framing.js";
import { dataLinePayload, isRecord, parseJsonObject, tokenCount } from "./lines.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";
import type {
  ResponsesUsage,
  ResponsesOutputItem,
  ResponsesObject,
  ResponsesEventBase,
  ResponsesLifecycleEvent,
  ResponsesOutputTextDelta,
  ResponsesOutputTextDone,
  ResponsesRefusalDelta,
  ResponsesRefusalDone,
  ResponsesOutputItemEvent,
  ResponsesContentPartEvent,
  ResponsesFunctionCallArgumentsDelta,
  ResponsesFunctionCallArgumentsDone,
  ResponsesReasoningSummaryTextDelta,
  ResponsesReasoningSummaryTextDone,
  ResponsesReasoningTextDelta,
  ResponsesReasoningTextDone,
  ResponsesErrorEvent,
  ResponsesUnknownEvent,
  ResponsesSseEvent,
} from "./responsesTypes.js";
export type {
  ResponsesUsage,
  ResponsesOutputItem,
  ResponsesObject,
  ResponsesEventBase,
  ResponsesLifecycleEvent,
  ResponsesOutputTextDelta,
  ResponsesOutputTextDone,
  ResponsesRefusalDelta,
  ResponsesRefusalDone,
  ResponsesOutputItemEvent,
  ResponsesContentPartEvent,
  ResponsesFunctionCallArgumentsDelta,
  ResponsesFunctionCallArgumentsDone,
  ResponsesReasoningSummaryTextDelta,
  ResponsesReasoningSummaryTextDone,
  ResponsesReasoningTextDelta,
  ResponsesReasoningTextDone,
  ResponsesErrorEvent,
  ResponsesUnknownEvent,
  ResponsesSseEvent,
};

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
function isValidErrorCode(value: unknown): value is string | number {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function buildError(obj: Record<string, unknown>): ResponsesErrorEvent {
  const src = isRecord(obj["error"]) ? obj["error"] : obj;
  const out: ResponsesErrorEvent = { type: "error", ...seqMeta(obj) };
  const message = optString(src["message"]);
  const errorType = optString(src["type"]);
  if (message !== undefined) out.message = message;
  if (isValidErrorCode(src["code"])) out.code = src["code"];
  if (typeof src["param"] === "string" || src["param"] === null) out.param = src["param"];
  if (errorType !== undefined && errorType !== "error") out.errorType = errorType;
  return out;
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
  const payload = dataLinePayload(line, options);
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


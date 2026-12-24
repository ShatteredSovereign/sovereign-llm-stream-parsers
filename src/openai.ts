/**
 * Parser for OpenAI-compatible chat completion streams
 * (`stream: true`, `data: {...}` lines ending with `data: [DONE]`).
 *
 * @packageDocumentation
 */

import { drainTail, splitChunk } from "./framing.js";
import { dataPayload, isRecord, parseJsonObject } from "./lines.js";
import { tokenCount, toolCallIndex } from "./numbers.js";
import type { ParseOptions, ParseResult, SkipReason, StreamDecoder } from "./types.js";

/** A text delta from the assistant's response. */
export interface SseTextDelta {
  type: "text";
  /** The text fragment. */
  content: string;
}

/**
 * A reasoning/thinking delta from a Chat Completions compatible model
 * (such as DeepSeek R1, Qwen, vLLM, Ollama, Mistral, or OpenRouter).
 *
 * Emitted when `delta.reasoning_content` is a non-empty string, or when
 * `delta.reasoning_content` is absent and `delta.reasoning` is a non-empty string.
 */
export interface SseReasoningDelta {
  type: "reasoning";
  /** The reasoning text fragment. */
  content: string;
}

/**
 * A tool call delta. Fragments arrive incrementally; combine them with
 * {@link accumulateToolCallDelta}.
 */
export interface SseToolCallDelta {
  type: "tool_call";
  /**
   * Tool call index within the response. A delta that came without a numeric
   * `index` reports 0 here and sets {@link SseToolCallDelta.indexMissing}.
   */
  index: number;
  /**
   * `true` when the server sent no numeric `index` for this delta, so
   * `index` is a stand-in. Gemini's OpenAI-compatible endpoint does this.
   * {@link accumulateToolCallDelta} then works out which call the delta
   * belongs to; code that keys calls by `index` itself must not trust it.
   * Absent otherwise.
   */
  indexMissing?: true | undefined;
  /** Tool call id (normally only on the first delta for this index). */
  id?: string | undefined;
  /** Function name (normally only on the first delta for this index). */
  functionName?: string | undefined;
  /** Fragment of the JSON arguments string; append fragments to rebuild it. */
  argumentsFragment?: string | undefined;
}

/** Token usage, when the API includes it in the stream. */
export interface SseUsage {
  type: "usage";
  /** Prompt tokens billed. */
  promptTokens: number;
  /** Completion tokens billed. */
  completionTokens: number;
  /** Prompt tokens served from the provider's cache, when reported. */
  cachedTokens?: number;
  /** Prompt tokens written to the provider's cache, when reported. */
  cacheWriteTokens?: number;
}

/** The `[DONE]` sentinel was received. */
export interface SseDone {
  type: "done";
}

/**
 * The model stopped generating. Comes from `finish_reason` of choice 0.
 *
 * It is not the end of the stream: a usage chunk and `[DONE]` usually follow.
 */
export interface SseFinish {
  type: "finish";
  /**
   * Why the model stopped. The OpenAI values are `"stop"`, `"length"`,
   * `"tool_calls"`, `"content_filter"` and the deprecated `"function_call"`.
   * Compatible servers may send others (`"error"`, `"eos"`), passed through
   * as sent. `"length"` means the output was cut off, so tool call arguments
   * may be incomplete JSON.
   */
  reason: string;
}

/**
 * The server reported a failure inside the stream, as `data: {"error": ...}`.
 *
 * The stream may or may not end after it; this parser does not throw.
 * Treat a stream that ends without a `done` event as incomplete.
 */
export interface SseError {
  type: "error";
  /** The error message, when the server sent one. */
  message?: string | undefined;
  /** The provider's error type, for example `"server_error"`, when sent. */
  errorType?: string | undefined;
  /** The provider's error code, when it is a string or a finite number. */
  code?: string | number | undefined;
}

/** Any event produced by {@link parseOpenAiSseChunk}. */
export type SseEvent =
  | SseTextDelta
  | SseReasoningDelta
  | SseToolCallDelta
  | SseFinish
  | SseUsage
  | SseDone
  | SseError;

/** Reports that part of the current line was skipped. */
type ReportSkip = (reason: SkipReason) => void;

/** A reporter that sends skips of `line` to `options.onSkippedLine`. */
function skipReporter(line: string, options: ParseOptions | undefined): ReportSkip {
  return (reason) => options?.onSkippedLine?.({ line: line.trim(), reason });
}

/** Build a usage event from an OpenAI `usage` object. */
function usageEvent(usage: Record<string, unknown>): SseUsage {
  const details = isRecord(usage["prompt_tokens_details"]) ? usage["prompt_tokens_details"] : {};
  const cachedTokens = tokenCount(details["cached_tokens"]);
  const cacheWriteTokens = tokenCount(details["cache_write_tokens"]);
  return {
    type: "usage",
    promptTokens: tokenCount(usage["prompt_tokens"]) ?? 0,
    completionTokens: tokenCount(usage["completion_tokens"]) ?? 0,
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/**
 * Convert the `error` field of a chunk to an event.
 *
 * A non-empty string or an object counts as an error, even an empty object.
 * `null`, `false`, `""` and other values do not: some servers send
 * `"error": null` on every chunk.
 */
function errorEvent(error: unknown): SseError | null {
  if (typeof error === "string") return error === "" ? null : { type: "error", message: error };
  if (!isRecord(error)) return null;
  const message = error["message"];
  const type = error["type"];
  const code = error["code"];
  const hasCode = typeof code === "string" || (typeof code === "number" && Number.isFinite(code));
  return {
    type: "error",
    ...(typeof message === "string" ? { message } : {}),
    ...(typeof type === "string" ? { errorType: type } : {}),
    ...(hasCode ? { code } : {}),
  };
}

/** Convert one entry of `delta.tool_calls` to a tool call event, or skip it. */
function toolCallEvent(entry: unknown, skip: ReportSkip): SseToolCallDelta | null {
  if (!isRecord(entry)) return null;
  const index = toolCallIndex(entry["index"]);
  if (index === null) {
    skip("invalid-tool-call-index");
    return null;
  }
  const fn = isRecord(entry["function"]) ? entry["function"] : {};
  return {
    type: "tool_call",
    index,
    ...(typeof entry["index"] === "number" ? {} : { indexMissing: true as const }),
    id: typeof entry["id"] === "string" ? entry["id"] : undefined,
    functionName: typeof fn["name"] === "string" ? fn["name"] : undefined,
    argumentsFragment: typeof fn["arguments"] === "string" ? fn["arguments"] : undefined,
  };
}

/** Convert a `delta` object to reasoning, text and tool call events. */
function deltaEvents(delta: Record<string, unknown>, skip: ReportSkip): SseEvent[] {
  const events: SseEvent[] = [];
  const reasoning =
    typeof delta["reasoning_content"] === "string" ? delta["reasoning_content"] : delta["reasoning"];
  if (typeof reasoning === "string" && reasoning !== "") {
    events.push({ type: "reasoning", content: reasoning });
  }
  const content = delta["content"];
  if (typeof content === "string" && content !== "") {
    events.push({ type: "text", content });
  }
  const toolCalls = delta["tool_calls"];
  if (Array.isArray(toolCalls)) {
    for (const entry of toolCalls as unknown[]) {
      const event = toolCallEvent(entry, skip);
      if (event) events.push(event);
    }
  }
  return events;
}

/** True for a `choices` entry that is choice 0: its `index` is 0, or it has no numeric `index`. */
function isPrimaryChoice(choice: unknown): boolean {
  return isRecord(choice) && (typeof choice["index"] !== "number" || choice["index"] === 0);
}

/**
 * Pick choice 0 out of `choices`. A request with `n > 1` streams the other
 * choices as entries with a higher `index`, often one per chunk, so the first
 * entry is not always choice 0. Reports the line once if any other choice is dropped.
 */
function primaryChoice(choices: unknown, skip: ReportSkip): unknown {
  if (!Array.isArray(choices)) return undefined;
  const entries = choices as unknown[];
  const primary = entries.find(isPrimaryChoice);
  if (entries.some((choice) => choice !== primary && isRecord(choice))) skip("non-primary-choice");
  return primary;
}

/** Convert choice 0 to its delta events, then a finish event if it has a reason. */
function choiceEvents(choice: unknown, skip: ReportSkip): SseEvent[] {
  if (!isRecord(choice)) return [];
  const events = isRecord(choice["delta"]) ? deltaEvents(choice["delta"], skip) : [];
  const reason = choice["finish_reason"];
  if (typeof reason === "string" && reason !== "") events.push({ type: "finish", reason });
  return events;
}

/**
 * Convert one decoded chunk object into zero or more events, always in this
 * order: content and tool calls, finish, usage, error.
 */
function eventsFromChunk(obj: Record<string, unknown>, skip: ReportSkip): SseEvent[] {
  const events = choiceEvents(primaryChoice(obj["choices"], skip), skip);
  const usage = obj["usage"];
  if (isRecord(usage)) events.push(usageEvent(usage));
  const error = errorEvent(obj["error"]);
  if (error) events.push(error);
  return events;
}

/** Convert complete lines to events. */
function eventsFromLines(lines: string[], options: ParseOptions | undefined): SseEvent[] {
  const events: SseEvent[] = [];
  for (const line of lines) {
    const payload = dataPayload(line);
    if (payload === null) continue;
    if (payload === "[DONE]") {
      events.push({ type: "done" });
      continue;
    }
    const obj = parseJsonObject(payload, line, options);
    if (obj) events.push(...eventsFromChunk(obj, skipReporter(line, options)));
  }
  return events;
}

/**
 * Parse one raw chunk of an OpenAI-compatible SSE stream into events.
 *
 * Only choice 0 is read: the entry of `choices` whose `index` is 0 or absent.
 * Other choices (`n > 1`) are dropped and reported once per line as
 * `"non-primary-choice"`. Lines that are not `data:` lines are ignored. A
 * `data:` line that is not a JSON object is skipped, and reported through
 * `options.onSkippedLine` when provided.
 *
 * @param chunk - Raw bytes from the response body.
 * @param buf - Leftover text from the previous call (`""` for the first call).
 * @param decoder - The same decoder instance for every call on one stream.
 * @param options - Optional hooks.
 * @returns The events completed by this chunk and the new leftover text.
 *
 * @example
 * ```ts
 * const decoder = new TextDecoder();
 * let buf = "";
 * for await (const chunk of response.body) {
 *   const { events, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
 *   buf = newBuf;
 *   // handle events
 * }
 * ```
 */
export function parseOpenAiSseChunk(
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): ParseResult<SseEvent> {
  const { lines, newBuf } = splitChunk(chunk, buf, decoder, options);
  return { events: eventsFromLines(lines, options), newBuf };
}

/**
 * Finish an OpenAI-compatible stream: flush the decoder and parse whatever is
 * left in `buf`, treating the end of the stream as the end of the last line.
 *
 * Call it once, after the last chunk, so a final `data:` line without a
 * trailing newline is not lost. Do not reuse `buf` or the decoder afterwards.
 *
 * @param buf - The `newBuf` returned by the last {@link parseOpenAiSseChunk} call.
 * @param decoder - The decoder used for the stream.
 * @param options - Optional hooks.
 * @returns The events found in the remaining text (often none).
 */
export function flushOpenAiSse(
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): SseEvent[] {
  return eventsFromLines(drainTail(buf, decoder, options), options);
}

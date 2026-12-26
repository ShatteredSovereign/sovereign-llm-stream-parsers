/**
 * Parser for native Google Gemini SSE streams
 * (`streamGenerateContent?alt=sse`).
 *
 * Each `data:` line carries a `GenerateContentResponse` JSON object containing
 * `candidates[].content.parts[]`, optional `finishReason`, `usageMetadata`,
 * `promptFeedback`, or a top-level `error` object.
 *
 * @packageDocumentation
 */

import { drainTail, splitChunk } from "./framing.js";
import { dataLinePayload, isRecord, parseJsonObject, tokenCount } from "./lines.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";

/** A regular text fragment from a Gemini candidate part. */
export interface GeminiTextEvent {
  type: "text";
  /** Text fragment. */
  content: string;
  /** Zero-based candidate index, when present. */
  candidateIndex?: number;
}

/** A model thought/reasoning fragment (`part.thought === true`). */
export interface GeminiThoughtEvent {
  type: "thought";
  /** Thought text fragment. */
  content: string;
  /** Zero-based candidate index, when present. */
  candidateIndex?: number;
}

/** A function call emitted by a Gemini candidate part. */
export interface GeminiFunctionCallEvent {
  type: "function_call";
  /** Function name. */
  name: string;
  /** Parsed arguments object (defaults to `{}` when omitted by the server). */
  args: Record<string, unknown>;
  /** Optional call identifier, when sent by the API. */
  id?: string;
  /** Zero-based candidate index, when present. */
  candidateIndex?: number;
}

/** A candidate finished generating. */
export interface GeminiFinishEvent {
  type: "finish";
  /** Why the candidate stopped (for example `"STOP"`, `"MAX_TOKENS"`, `"SAFETY"`). */
  reason: string;
  /** Optional human-readable finish message. */
  finishMessage?: string;
  /** Zero-based candidate index, when present. */
  candidateIndex?: number;
}

/** Token usage metadata reported by Gemini. */
export interface GeminiUsageEvent {
  type: "usage";
  /** Prompt tokens billed. */
  promptTokens: number;
  /** Candidate output tokens billed. */
  candidatesTokens: number;
  /** Total tokens billed. */
  totalTokens: number;
  /** Thinking/reasoning tokens billed, when reported. */
  thoughtsTokens?: number;
  /** Cached prompt tokens, when reported. */
  cachedTokens?: number;
  /** Tool-use prompt tokens, when reported. */
  toolUsePromptTokens?: number;
}

/** Prompt-level safety feedback or block reason reported by Gemini. */
export interface GeminiPromptFeedbackEvent {
  type: "prompt_feedback";
  /** Reason the prompt was blocked, when present. */
  blockReason?: string;
  /** Human-readable block explanation, when present. */
  blockReasonMessage?: string;
  /** Safety ratings returned for the prompt, when present. */
  safetyRatings?: Record<string, unknown>[];
}

/** An in-stream error object reported by the Gemini API. */
export interface GeminiErrorEvent {
  type: "error";
  /** Error message, when provided. */
  message?: string;
  /** Error code (HTTP/gRPC number or string), when provided. */
  code?: number | string;
  /** gRPC status string (for example `"RESOURCE_EXHAUSTED"`), when provided. */
  status?: string;
}

/** Any event produced by {@link parseGeminiSseChunk} or {@link flushGeminiSse}. */
export type GeminiSseEvent =
  | GeminiTextEvent
  | GeminiThoughtEvent
  | GeminiFunctionCallEvent
  | GeminiFinishEvent
  | GeminiUsageEvent
  | GeminiPromptFeedbackEvent
  | GeminiErrorEvent;

/** Read a non-negative safe integer candidate index, or undefined. */
function optCandidateIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Convert one Gemini content part into zero or more events. */
function functionCallEvent(fn: unknown, idx: { candidateIndex?: number }): GeminiFunctionCallEvent | null {
  if (!isRecord(fn) || typeof fn["name"] !== "string" || fn["name"] === "") return null;
  const id = typeof fn["id"] === "string" ? fn["id"] : undefined;
  return {
    type: "function_call",
    name: fn["name"],
    args: isRecord(fn["args"]) ? fn["args"] : {},
    ...(id !== undefined ? { id } : {}),
    ...idx,
  };
}

function partEvents(part: unknown, candidateIndex: number | undefined): GeminiSseEvent[] {
  if (!isRecord(part)) return [];
  const events: GeminiSseEvent[] = [];
  const idx = candidateIndex !== undefined ? { candidateIndex } : {};
  if (typeof part["text"] === "string" && part["text"] !== "") {
    events.push({ type: part["thought"] === true ? "thought" : "text", content: part["text"], ...idx });
  }
  const call = functionCallEvent(part["functionCall"], idx);
  if (call) events.push(call);
  return events;
}

/** Convert one Gemini candidate entry into part events and an optional finish event. */
function candidateFinishEvent(candidate: Record<string, unknown>, candidateIndex: number | undefined): GeminiFinishEvent | null {
  const reason = candidate["finishReason"];
  if (typeof reason !== "string" || reason === "") return null;
  const finishMessage = typeof candidate["finishMessage"] === "string" ? candidate["finishMessage"] : undefined;
  return {
    type: "finish",
    reason,
    ...(finishMessage !== undefined ? { finishMessage } : {}),
    ...(candidateIndex !== undefined ? { candidateIndex } : {}),
  };
}

function candidateEvents(candidate: unknown): GeminiSseEvent[] {
  if (!isRecord(candidate)) return [];
  const events: GeminiSseEvent[] = [];
  const candidateIndex = optCandidateIndex(candidate["index"]);
  const content = candidate["content"];
  if (isRecord(content) && Array.isArray(content["parts"])) {
    for (const part of content["parts"] as unknown[]) events.push(...partEvents(part, candidateIndex));
  }
  const finish = candidateFinishEvent(candidate, candidateIndex);
  if (finish) events.push(finish);
  return events;
}

/** Build a usage event from `usageMetadata`. */
function usageEvent(usage: Record<string, unknown>): GeminiUsageEvent {
  const promptTokens = tokenCount(usage["promptTokenCount"]) ?? 0;
  const candidatesTokens = tokenCount(usage["candidatesTokenCount"]) ?? 0;
  const totalTokens = tokenCount(usage["totalTokenCount"]) ?? promptTokens + candidatesTokens;
  const thoughtsTokens = tokenCount(usage["thoughtsTokenCount"]);
  const cachedTokens = tokenCount(usage["cachedContentTokenCount"]);
  const toolUsePromptTokens = tokenCount(usage["toolUsePromptTokenCount"]);
  return {
    type: "usage",
    promptTokens,
    candidatesTokens,
    totalTokens,
    ...(thoughtsTokens !== undefined ? { thoughtsTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(toolUsePromptTokens !== undefined ? { toolUsePromptTokens } : {}),
  };
}

/** Build a prompt feedback event when `promptFeedback` carries a reason or ratings. */
function optStringField(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

function promptFeedbackEvent(pf: Record<string, unknown>): GeminiPromptFeedbackEvent | null {
  const out: GeminiPromptFeedbackEvent = { type: "prompt_feedback" };
  const blockReason = optStringField(pf, "blockReason");
  const blockReasonMessage = optStringField(pf, "blockReasonMessage");
  const rawRatings = Array.isArray(pf["safetyRatings"]) ? (pf["safetyRatings"] as unknown[]).filter(isRecord) : [];
  if (blockReason !== undefined) out.blockReason = blockReason;
  if (blockReasonMessage !== undefined) out.blockReasonMessage = blockReasonMessage;
  if (rawRatings.length > 0) out.safetyRatings = rawRatings;
  return blockReason === undefined && blockReasonMessage === undefined && rawRatings.length === 0 ? null : out;
}

/** Build an error event from a top-level `error` field. */
function isGeminiErrorCode(code: unknown): code is string | number {
  return typeof code === "string" || (typeof code === "number" && Number.isFinite(code));
}

function errorEvent(error: unknown): GeminiErrorEvent | null {
  if (typeof error === "string") return error === "" ? null : { type: "error", message: error };
  if (!isRecord(error)) return null;
  const out: GeminiErrorEvent = { type: "error" };
  const message = optStringField(error, "message");
  const status = optStringField(error, "status");
  if (message !== undefined) out.message = message;
  if (isGeminiErrorCode(error["code"])) out.code = error["code"];
  if (status !== undefined) out.status = status;
  return out;
}

/** Convert one decoded Gemini SSE object into zero or more events. */
function eventsFromChunk(obj: Record<string, unknown>): GeminiSseEvent[] {
  const events: GeminiSseEvent[] = [];
  if (Array.isArray(obj["candidates"])) {
    for (const candidate of obj["candidates"] as unknown[]) {
      events.push(...candidateEvents(candidate));
    }
  }
  if (isRecord(obj["promptFeedback"])) {
    const pf = promptFeedbackEvent(obj["promptFeedback"]);
    if (pf) events.push(pf);
  }
  if (isRecord(obj["usageMetadata"])) {
    events.push(usageEvent(obj["usageMetadata"]));
  }
  const error = errorEvent(obj["error"]);
  if (error) events.push(error);
  return events;
}

/** Convert complete lines to events. */
function eventsFromLines(lines: string[], options: ParseOptions | undefined): GeminiSseEvent[] {
  const events: GeminiSseEvent[] = [];
  for (const line of lines) {
    const payload = dataLinePayload(line, options);
    if (!payload || payload === "[DONE]") continue;
    const obj = parseJsonObject(payload, line, options);
    if (obj) events.push(...eventsFromChunk(obj));
  }
  return events;
}

/**
 * Parse one raw chunk of a native Google Gemini SSE stream
 * (`streamGenerateContent?alt=sse`) into events.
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
export function parseGeminiSseChunk(
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): ParseResult<GeminiSseEvent> {
  const { lines, newBuf } = splitChunk(chunk, buf, decoder, options);
  return { events: eventsFromLines(lines, options), newBuf };
}

/**
 * Finish a native Google Gemini SSE stream: flush the decoder and parse
 * whatever is left in `buf`, treating the end of the stream as the end of the
 * last line.
 *
 * Call it once, after the last chunk. Do not reuse `buf` or the decoder
 * afterwards.
 *
 * @param buf - The `newBuf` returned by the last {@link parseGeminiSseChunk} call.
 * @param decoder - The decoder used for the stream.
 * @param options - Optional hooks.
 * @returns The events found in the remaining text (often none).
 */
export function flushGeminiSse(
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
): GeminiSseEvent[] {
  return eventsFromLines(drainTail(buf, decoder, options), options);
}

/**
 * Dependency-free parsers for LLM streaming (SSE) responses.
 *
 * @packageDocumentation
 */

export type { ParseOptions, ParseResult, SkippedLine, SkipReason, StreamDecoder } from "./types.js";
export type {
  SseDone,
  SseError,
  SseEvent,
  SseFinish,
  SseTextDelta,
  SseToolCallDelta,
  SseUsage,
} from "./openai.js";
export { flushOpenAiSse, parseOpenAiSseChunk } from "./openai.js";
export type {
  AnthropicBlockType,
  AnthropicDelta,
  AnthropicSseEvent,
  AnthropicStartUsage,
} from "./anthropic.js";
export { flushAnthropicSse, parseAnthropicSseChunk, parseAnthropicSseLine } from "./anthropic.js";
export type { AccumulatedToolCall } from "./toolCalls.js";
export { accumulateToolCallDelta } from "./toolCalls.js";

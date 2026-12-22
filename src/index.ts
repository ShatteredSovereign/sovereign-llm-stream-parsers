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
  AnthropicContentBlock,
  AnthropicDelta,
  AnthropicMessageDelta,
  AnthropicSseEvent,
  AnthropicStartUsage,
  KnownAnthropicBlockType,
} from "./anthropic.js";
export { flushAnthropicSse, parseAnthropicSseChunk, parseAnthropicSseLine } from "./anthropic.js";
export type { AccumulatedAnthropicToolUse } from "./anthropicToolUse.js";
export { accumulateAnthropicToolUse } from "./anthropicToolUse.js";
export type { AccumulatedToolCall } from "./toolCalls.js";
export { accumulateToolCallDelta } from "./toolCalls.js";

export { buildFeedbackReport, detectContext, feedbackUrl, redactText } from "./feedback.js";
export type {
  FeedbackContext,
  FeedbackField,
  FeedbackInput,
  FeedbackKind,
  FeedbackLink,
  FeedbackReport,
  FeedbackUrlOptions,
  RedactOptions,
} from "./feedback.js";
export type { PartialJsonOptions, PartialJsonResult } from "./partialJson.js";
export { parsePartialJson } from "./partialJson.js";
export type { ChunkParser, StreamChunk, StreamSource } from "./adapters.js";
export { createParserTransformStream, iterateStream } from "./adapters.js";
export { anthropicSseParser, openAiSseParser } from "./adapters.js";

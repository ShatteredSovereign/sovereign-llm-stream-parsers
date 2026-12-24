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
  SseReasoningDelta,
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
export type {
  ResponsesContentPartEvent,
  ResponsesErrorEvent,
  ResponsesEventBase,
  ResponsesFunctionCallArgumentsDelta,
  ResponsesFunctionCallArgumentsDone,
  ResponsesLifecycleEvent,
  ResponsesObject,
  ResponsesOutputItem,
  ResponsesOutputItemEvent,
  ResponsesOutputTextDelta,
  ResponsesOutputTextDone,
  ResponsesReasoningSummaryTextDelta,
  ResponsesReasoningSummaryTextDone,
  ResponsesReasoningTextDelta,
  ResponsesReasoningTextDone,
  ResponsesRefusalDelta,
  ResponsesRefusalDone,
  ResponsesSseEvent,
  ResponsesUnknownEvent,
  ResponsesUsage,
} from "./responses.js";
export { flushResponsesSse, parseResponsesSseChunk, parseResponsesSseLine } from "./responses.js";
export type { AccumulatedResponsesFunctionCall } from "./responsesToolCalls.js";
export {
  accumulateResponsesFunctionCall,
  finalizeResponsesFunctionCalls,
} from "./responsesToolCalls.js";
export type {
  GeminiErrorEvent,
  GeminiFinishEvent,
  GeminiFunctionCallEvent,
  GeminiPromptFeedbackEvent,
  GeminiSseEvent,
  GeminiTextEvent,
  GeminiThoughtEvent,
  GeminiUsageEvent,
} from "./gemini.js";
export { flushGeminiSse, parseGeminiSseChunk } from "./gemini.js";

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
export {
  anthropicSseParser,
  geminiSseParser,
  openAiSseParser,
  responsesSseParser,
} from "./adapters.js";

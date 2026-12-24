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
export type { ChunkParser, StreamChunk, StreamSource } from "./streams.js";
export { createParserTransformStream, iterateStream } from "./streams.js";
export {
  anthropicSseParser,
  geminiSseParser,
  openAiSseParser,
  responsesSseParser,
} from "./streams.js";

export {
  applyUpdate,
  classifyInstallPath,
  defaultCommandRunner,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
  spawnTarget,
  upgradeCommandFor,
} from "./selfUpdate.js";
export type {
  ApplyUpdateOptions,
  CommandRunner,
  InstallDetectInput,
  InstallMode,
  PackageManager,
  UpdateOutcome,
} from "./selfUpdate.js";
export {
  BUILD_AGE_HINT_DAYS,
  buildAgeDays,
  buildAgeHintLine,
  isAgeHintSuppressed,
  parseIsoDateUtc,
  TOOL_RELEASE_DATE,
} from "./updateNotice.js";
export type { BuildAgeHintInput } from "./updateNotice.js";

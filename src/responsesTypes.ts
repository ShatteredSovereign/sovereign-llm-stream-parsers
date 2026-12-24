/**
 * Type definitions for the OpenAI Responses API streaming format.
 *
 * @packageDocumentation
 */

/** Shared metadata fields on Responses API streaming events. */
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

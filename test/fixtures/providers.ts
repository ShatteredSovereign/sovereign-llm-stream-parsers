/**
 * Stream transcripts in the shapes the providers document or were seen to send.
 *
 * These are reconstructed by hand from provider documentation and public bug
 * reports, not recorded from live calls. Each fixture carries the events a
 * correct parser must produce, so the same transcript can be replayed under
 * every chunking.
 */
import type { AnthropicSseEvent, SseEvent } from "../../src/index.js";

/** A transcript and the events it must produce. */
export interface Fixture<E> {
  name: string;
  /** The wire text, with LF line endings. */
  text: string;
  expected: E[];
}

/** One `data:` frame, with an optional `event:` line before it. */
function frame(payload: unknown, eventName?: string): string {
  const head = eventName === undefined ? "" : `event: ${eventName}\n`;
  return `${head}data: ${JSON.stringify(payload)}\n\n`;
}

/** An Anthropic transcript: every event is framed with its own `event:` line, as the API does. */
function anthropic(name: string, events: AnthropicSseEvent[]): Fixture<AnthropicSseEvent> {
  return { name, text: events.map((e) => frame(e, e.type)).join(""), expected: events };
}

/** A `chat.completion.chunk` carrying one choice. */
function chunk(delta: object, finishReason: string | null = null, extra: object = {}): object {
  return {
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 1764979200,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  };
}

const START = {
  type: "message_start",
  message: {
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    content: [],
    model: "claude-fixture",
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 25, cache_read_input_tokens: 10, output_tokens: 1 },
  },
} as const;

/** Anthropic: text with a `ping` between the block start and the first delta, as the docs show. */
export const ANTHROPIC_TEXT = anthropic("anthropic text with ping", [
  START,
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "ping" },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Héllo" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " 😀 wörld" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 15 } },
  { type: "message_stop" },
]);

/** Anthropic: a thinking block with its signature, then a `tool_use` block with fragmented JSON. */
export const ANTHROPIC_THINKING_TOOL = anthropic("anthropic thinking then tool_use", [
  START,
  { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Euclid: 1071 = 2 × 462 + 147" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "EqQBCgIYAhIM1gbcDa9GJwZA2b3h" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_01", name: "get_weather" } },
  { type: "ping" },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"location": "Lake ' } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'Charles, LA"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 42 } },
  { type: "message_stop" },
]);

/** Anthropic: the `overloaded_error` event the docs show arriving mid-stream. */
export const ANTHROPIC_ERROR = anthropic("anthropic mid-stream overloaded_error", [
  START,
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Partial" } },
  { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
]);

/** Anthropic: a server-side tool block, which has block types and deltas the library does not list. */
export const ANTHROPIC_SERVER_TOOL = anthropic("anthropic server tool and citations", [
  START,
  { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srvtoolu_01", name: "web_search" } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"lake charles"}' } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "srvtoolu_01", content: [] } },
  { type: "content_block_stop", index: 1 },
  { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://example.com" } } },
  { type: "content_block_stop", index: 2 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
]);

/** OpenAI: text, the finish chunk, then the usage-only chunk (empty `choices`) that `include_usage` adds. */
export const OPENAI_TEXT: Fixture<SseEvent> = {
  name: "openai text with usage chunk",
  text: [
    frame(chunk({ role: "assistant", content: "", refusal: null }, null, { usage: null })),
    frame(chunk({ content: "Héllo" }, null, { usage: null })),
    ": keep-alive\n\n",
    frame(chunk({ content: " wörld 👋🏽" }, null, { usage: null })),
    frame(chunk({}, "stop", { usage: null })),
    frame({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1764979200, model: "fixture-model", choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19, prompt_tokens_details: { cached_tokens: 4 } } }),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "text", content: "Héllo" },
    { type: "text", content: " wörld 👋🏽" },
    { type: "finish", reason: "stop" },
    { type: "usage", promptTokens: 12, completionTokens: 7, cachedTokens: 4 },
    { type: "done" },
  ],
};

/** OpenAI: two parallel tool calls whose fragments interleave, ended by `finish_reason: "tool_calls"`. */
export const OPENAI_PARALLEL_TOOLS: Fixture<SseEvent> = {
  name: "openai parallel tool calls",
  text: [
    frame(chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "get_weather", arguments: "" } }] })),
    frame(chunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] })),
    frame(chunk({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "get_time", arguments: "" } }] })),
    frame(chunk({ tool_calls: [{ index: 1, function: { arguments: '{"tz":"UTC"}' } }] })),
    frame(chunk({ tool_calls: [{ index: 0, function: { arguments: '"São Paulo"}' } }] })),
    frame(chunk({}, "tool_calls")),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "tool_call", index: 0, id: "call_a", functionName: "get_weather", argumentsFragment: "" },
    { type: "tool_call", index: 0, id: undefined, functionName: undefined, argumentsFragment: '{"city":' },
    { type: "tool_call", index: 1, id: "call_b", functionName: "get_time", argumentsFragment: "" },
    { type: "tool_call", index: 1, id: undefined, functionName: undefined, argumentsFragment: '{"tz":"UTC"}' },
    { type: "tool_call", index: 0, id: undefined, functionName: undefined, argumentsFragment: '"São Paulo"}' },
    { type: "finish", reason: "tool_calls" },
    { type: "done" },
  ],
};

/** OpenAI: a server error after the 200 status, with an `"error": null` field on the earlier chunks. */
export const OPENAI_ERROR: Fixture<SseEvent> = {
  name: "openai mid-stream error",
  text: [
    frame(chunk({ content: "Par" }, null, { error: null })),
    frame({ error: { message: "The server had an error while processing your request.", type: "server_error", code: "internal_error" } }),
  ].join(""),
  expected: [
    { type: "text", content: "Par" },
    { type: "error", message: "The server had an error while processing your request.", errorType: "server_error", code: "internal_error" },
  ],
};

/**
 * xAI chat completions: `reasoning_content` deltas first, `role` on every
 * delta, a cumulative `usage` object on every chunk, and a tool call that
 * arrives whole in one chunk.
 */
export const XAI_REASONING_TOOL: Fixture<SseEvent> = {
  name: "xai reasoning, usage on every chunk, whole tool call",
  text: [
    frame(chunk({ reasoning_content: "The", role: "assistant" }, null, { usage: { prompt_tokens: 41, completion_tokens: 1, total_tokens: 42, prompt_tokens_details: { text_tokens: 41, audio_tokens: 0, image_tokens: 0, cached_tokens: 0 } }, system_fingerprint: "fp_fixture" })),
    frame(chunk({ content: "Ah", role: "assistant" }, null, { usage: { prompt_tokens: 41, completion_tokens: 2, total_tokens: 43, prompt_tokens_details: { cached_tokens: 0 } } })),
    frame(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_xai_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Lake Charles"}' } }] }, null, { usage: { prompt_tokens: 41, completion_tokens: 20, total_tokens: 61, prompt_tokens_details: { cached_tokens: 0 } } })),
    frame(chunk({}, "tool_calls", { usage: { prompt_tokens: 41, completion_tokens: 20, total_tokens: 61, prompt_tokens_details: { cached_tokens: 0 } } })),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "reasoning", content: "The" },
    { type: "usage", promptTokens: 41, completionTokens: 1, cachedTokens: 0 },
    { type: "text", content: "Ah" },
    { type: "usage", promptTokens: 41, completionTokens: 2, cachedTokens: 0 },
    { type: "tool_call", index: 0, id: "call_xai_1", functionName: "get_weather", argumentsFragment: '{"city":"Lake Charles"}' },
    { type: "usage", promptTokens: 41, completionTokens: 20, cachedTokens: 0 },
    { type: "finish", reason: "tool_calls" },
    { type: "usage", promptTokens: 41, completionTokens: 20, cachedTokens: 0 },
    { type: "done" },
  ],
};

/** Gemini's OpenAI-compatible endpoint: text chunks with `role` on every delta, and `finish_reason: "stop"` plus usage on the last chunk. */
export const GEMINI_TEXT: Fixture<SseEvent> = {
  name: "gemini openai-compat text",
  text: [
    frame({ choices: [{ delta: { content: "Hello", role: "assistant" }, index: 0 }], created: 1766745245, id: "nWROae6BB5rhkdUP9qDwuAw", model: "gemini-fixture", object: "chat.completion.chunk" }),
    frame({ choices: [{ delta: { content: " there – ¿qué tal?", role: "assistant" }, index: 0 }], created: 1766745245, id: "nWROae6BB5rhkdUP9qDwuAw", model: "gemini-fixture", object: "chat.completion.chunk" }),
    frame({ choices: [{ delta: { role: "assistant" }, finish_reason: "stop", index: 0 }], created: 1766745245, id: "nWROae6BB5rhkdUP9qDwuAw", model: "gemini-fixture", object: "chat.completion.chunk", usage: { completion_tokens: 9, prompt_tokens: 4, total_tokens: 13 } }),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "text", content: "Hello" },
    { type: "text", content: " there – ¿qué tal?" },
    { type: "finish", reason: "stop" },
    { type: "usage", promptTokens: 4, completionTokens: 9 },
    { type: "done" },
  ],
};

/**
 * Gemini's OpenAI-compatible endpoint sends a whole function call in one
 * chunk, with no `index` on the tool call, an `id` such as
 * `function-call-<digits>`, an `extra_content` thought signature, and
 * `finish_reason: "stop"` (not `"tool_calls"`) afterwards. Reported at
 * openai/openai-python#2806.
 */
export const GEMINI_TOOL: Fixture<SseEvent> = {
  name: "gemini openai-compat tool call without index",
  text: [
    frame({ choices: [{ delta: { role: "assistant", tool_calls: [{ extra_content: { google: { thought_signature: "ErUECrIEAXLI2nxC8Bvt" } }, function: { arguments: '{"location":"Chicago, IL"}', name: "get_weather" }, id: "function-call-6343865352258303385", type: "function" }] }, index: 0 }], created: 1766745245, id: "nWROae6BB5rhkdUP9qDwuAw", model: "gemini-fixture", object: "chat.completion.chunk" }),
    frame({ choices: [{ delta: { role: "assistant" }, finish_reason: "stop", index: 0 }], created: 1766745245, id: "nWROae6BB5rhkdUP9qDwuAw", model: "gemini-fixture", object: "chat.completion.chunk" }),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "tool_call", index: 0, indexMissing: true, id: "function-call-6343865352258303385", functionName: "get_weather", argumentsFragment: '{"location":"Chicago, IL"}' },
    { type: "finish", reason: "stop" },
    { type: "done" },
  ],
};

/**
 * Two parallel function calls from Gemini's OpenAI-compatible endpoint, each
 * whole in its own chunk and neither with an `index`. Reconstructed from the
 * single-call chunk reported at openai/openai-python#2806; the multi-call
 * shape is inferred from the same missing `index`, not recorded.
 */
export const GEMINI_PARALLEL_TOOLS: Fixture<SseEvent> = {
  name: "gemini openai-compat parallel tool calls without index",
  text: [
    frame({ choices: [{ delta: { role: "assistant", tool_calls: [{ function: { arguments: '{"location":"Chicago, IL"}', name: "get_weather" }, id: "function-call-111", type: "function" }] }, index: 0 }], id: "g", object: "chat.completion.chunk" }),
    frame({ choices: [{ delta: { role: "assistant", tool_calls: [{ function: { arguments: '{"tz":"UTC"}', name: "get_time" }, id: "function-call-222", type: "function" }] }, index: 0 }], id: "g", object: "chat.completion.chunk" }),
    frame({ choices: [{ delta: { role: "assistant" }, finish_reason: "stop", index: 0 }], id: "g", object: "chat.completion.chunk" }),
    "data: [DONE]\n\n",
  ].join(""),
  expected: [
    { type: "tool_call", index: 0, indexMissing: true, id: "function-call-111", functionName: "get_weather", argumentsFragment: '{"location":"Chicago, IL"}' },
    { type: "tool_call", index: 0, indexMissing: true, id: "function-call-222", functionName: "get_time", argumentsFragment: '{"tz":"UTC"}' },
    { type: "finish", reason: "stop" },
    { type: "done" },
  ],
};

/** Every Anthropic fixture. */
export const ANTHROPIC_FIXTURES = [ANTHROPIC_TEXT, ANTHROPIC_THINKING_TOOL, ANTHROPIC_ERROR, ANTHROPIC_SERVER_TOOL];

/** Every OpenAI-compatible fixture. */
export const OPENAI_FIXTURES = [OPENAI_TEXT, OPENAI_PARALLEL_TOOLS, OPENAI_ERROR, XAI_REASONING_TOOL, GEMINI_TEXT, GEMINI_TOOL, GEMINI_PARALLEL_TOOLS];

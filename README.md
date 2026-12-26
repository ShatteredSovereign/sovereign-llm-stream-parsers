# sovereign-llm-stream-parsers

[![npm](https://img.shields.io/npm/v/sovereign-llm-stream-parsers.svg)](https://www.npmjs.com/package/sovereign-llm-stream-parsers)
[![CI](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Small, dependency-free TypeScript parsers for the Server-Sent Events (SSE) streams that LLM APIs return, including `fetch` response bodies. They turn raw response bytes into typed events, and they include a helper that rebuilds streamed tool calls.

- **OpenAI-compatible Chat Completions** streams (text, `reasoning_content` / `reasoning`, tool calls, finish reason, usage, errors, `[DONE]`)
- **OpenAI / xAI Responses API** (`POST /v1/responses`) streams (lifecycle, normalized usage, encrypted reasoning preservation, text/refusal, function-call arguments, reasoning deltas, errors, and forward-compatible `unknown` passthrough)
- **Anthropic Messages API** streams (typed events and `tool_use` / `server_tool_use` accumulation)
- **Native Google Gemini SSE** (`streamGenerateContent?alt=sse`) streams (text, `thought`, `function_call`, `finish`, `usage`, `prompt_feedback`, `error`)
- Tool-call accumulators for OpenAI Chat Completions, Responses API `function_call` items, and Anthropic `tool_use` blocks
- `iterateStream` and `createParserTransformStream`, which feed a `ReadableStream`, a `fetch` response body or an async iterable through any parser without threading `buf` and a decoder by hand
- `parsePartialJson`, which reads tool-call arguments that are still arriving or were cut off

The parsers are pure functions. They do no I/O and make no network requests, so you bring your own HTTP client. There are no runtime dependencies.

![Terminal demo: one damaged CRLF stream with emoji, CJK text and a tool call through two naive readers and this library, then the stress benchmark table](https://raw.githubusercontent.com/ShatteredSovereign/sovereign-llm-stream-parsers/main/docs/demo.gif)

## Quick start

No network and no API key needed. This feeds a small stream, cut at awkward places, through the parser:

```ts
import { accumulateToolCallDelta, flushOpenAiSse, parseOpenAiSseChunk } from "sovereign-llm-stream-parsers";

const wire =
  'data: {"choices":[{"delta":{"content":"東京は晴れ 🌤️"}}]}\r\n\r\n' +
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":\\"東京\\"}"}}]}}]}\r\n\r\n' +
  "data: [DONE]\r\n\r\n";
const bytes = new TextEncoder().encode(wire);

const decoder = new TextDecoder(); // one per stream
const calls = new Map();
let buf = "";
let text = "";
for (let i = 0; i < bytes.length; i += 5) {
  // 5-byte chunks: the emoji and the CJK characters are cut in half
  const { events, newBuf } = parseOpenAiSseChunk(bytes.subarray(i, i + 5), buf, decoder);
  buf = newBuf;
  for (const event of events) {
    if (event.type === "text") text += event.content;
    if (event.type === "tool_call") accumulateToolCallDelta(calls, event);
  }
}
flushOpenAiSse(buf, decoder); // a last line without a newline would be emitted here

console.log(text); // 東京は晴れ 🌤️
console.log([...calls.values()]); // [{ id: "call_1", name: "get_weather", arguments: '{"city":"東京"}' }]
```

## Stress tested

A seeded benchmark feeds 227,187 damaged streams (1-byte and random chunks, emoji and CJK cut in half, CRLF and lone-CR framing, connections that die mid-event, garbled events, tool-call arguments cut by the token limit) to this library and to two naive split-and-`JSON.parse` readers. The library failed none of them. The benchmark also found a bug in 0.4.1, where a stream framed with lone CR line endings produced no events at all. It is fixed in 0.4.2. Throughput, memory and the exact method are in the [stress report](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/blob/main/docs/benchmarks/2026-12-21-stream-stress/report.md), and you can rerun everything with `npm run bench`.

## Install

```sh
npm install sovereign-llm-stream-parsers
```

To try the latest `main` branch, which can be ahead of npm, install from Git (npm builds it on install):

```sh
npm install github:ShatteredSovereign/sovereign-llm-stream-parsers
```

Requires Node 22.12 or newer (Node 18 and 20 are past upstream end-of-life). Working on the repository itself needs 22.22.2 or newer (or 24.15+ on Node 24); see [CONTRIBUTING.md](CONTRIBUTING.md). The parsers use only `TextDecoder` and `Uint8Array`, so other runtimes that have them may work, but only Node is tested. ESM only. In TypeScript, `for await` over `res.body` needs `@types/node` (or `"lib": ["DOM", "DOM.AsyncIterable"]`); with only the `DOM` lib it does not type-check.

## How the parsers work

Each call takes the next chunk of bytes and the leftover text from the previous call. It returns the events found and the new leftover text:

```ts
const { events, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
```

- Create one `TextDecoder` per stream and pass the same instance to every call, so multi-byte characters split across chunks decode correctly.
- Pass `newBuf` back in on the next call. Start with `""`.
- A line ends at LF, CRLF or a lone CR, as the SSE specification says, however the stream is cut into chunks.
- Lines that are not `data:` lines (comments, `event:` lines, blanks) are ignored. That is normal SSE framing.
- A `data:` line whose JSON is invalid, is not an object, nests deeper than 64 levels, carries a disallowed control character, or (Anthropic / Responses) has no string `type` is skipped. Pass `onSkippedLine` to see each one (see "Skipped lines"). The parsers read SSE, not NDJSON.

## OpenAI-compatible streams

The examples use `OPENAI_MODEL` or `ANTHROPIC_MODEL` when that variable is set; when it is not, they ask the provider which models your account can use and pick one, so no model id is written into this README.

```ts
import { flushOpenAiSse, parseOpenAiSseChunk } from "sovereign-llm-stream-parsers";

// Model: OPENAI_MODEL if set; otherwise a "mini" chat model from your account's list
// (the list also has mini transcription, speech, audio and realtime models).
let model = process.env.OPENAI_MODEL;
if (!model) {
  const list = await fetch("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
  });
  if (list.ok) {
    const { data } = (await list.json()) as { data: { id: string }[] };
    const notChat = ["realtime", "transcribe", "tts", "audio", "image", "embedding", "moderation", "search", "live"];
    model = data.map((m) => m.id).find((id) => id.includes("mini") && !notChat.some((word) => id.includes(word)));
  }
}
if (!model) throw new Error("No model found: set OPENAI_MODEL to a model id your account can use.");

const res = await fetch("https://api.openai.com/v1/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
  },
  body: JSON.stringify({
    model,
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: "user", content: "Say hello." }],
  }),
});
// An HTTP error (bad key, retired model) is a JSON body, not a stream: check first.
if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const decoder = new TextDecoder();
let buf = "";
for await (const chunk of res.body) {
  const { events, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
  buf = newBuf;
  for (const evt of events) {
    if (evt.type === "text") process.stdout.write(evt.content);
    if (evt.type === "usage") console.log(evt.promptTokens, evt.completionTokens);
    if (evt.type === "done") console.log("\n[done]");
  }
}
// After the last chunk: parse anything still buffered (see "Ending a stream").
for (const evt of flushOpenAiSse(buf, decoder)) {
  if (evt.type === "text") process.stdout.write(evt.content);
}
```

Events (`SseEvent`):

| `type` | Fields |
| --- | --- |
| `text` | `content` |
| `tool_call` | `index`, `id?`, `functionName?`, `argumentsFragment?` |
| `finish` | `reason` |
| `usage` | `promptTokens`, `completionTokens`, `cachedTokens?`, `cacheWriteTokens?` |
| `done` | none |
| `error` | `message?`, `errorType?`, `code?` |

Numbers from the stream are treated as untrusted. Token counts are whole numbers from 0 to `Number.MAX_SAFE_INTEGER`: negatives become 0, fractions round down, and a value that is not a finite number (such as `1e309`) is read as 0 (or left out, for the optional cache counts). A `tool_calls` entry whose `index` is a number but not a non-negative whole number is skipped and reported through `onSkippedLine` with the reason `"invalid-tool-call-index"`; the other entries of that line still parse. A missing or non-numeric `index` is reported as 0 with `indexMissing: true` on the event; see "Tool calls".

Any server that speaks the same wire format should work (many gateways and local servers do). `cachedTokens` and `cacheWriteTokens` come from `usage.prompt_tokens_details.cached_tokens` and `.cache_write_tokens` when the server sends them.

## Ending a stream

The parsers only emit an event once its line is complete (terminated by `\n`). When the stream ends, call the matching flush function once with the final `buf` and the same decoder. It flushes the decoder and parses what is left, so a last `data:` line without a trailing newline is not lost:

```ts
const rest = flushOpenAiSse(buf, decoder); // or flushAnthropicSse
```

Flush returns an empty array when the stream ended cleanly. Do not reuse `buf` or the decoder after flushing.

## Why the model stopped

The `finish_reason` of choice 0 becomes a `finish` event with the reason as the server sent it: `"stop"`, `"length"`, `"tool_calls"`, `"content_filter"` or `"function_call"` for OpenAI, and whatever else a compatible server uses. A `null` or empty reason produces no event. Check it before you trust the output: `"length"` means the answer was cut off (tool call `arguments` may be incomplete JSON), and `"content_filter"` means content was withheld. A `finish` event is not the end of the stream; a usage chunk and `[DONE]` usually follow.

Within one chunk, events are always ordered: text and tool calls, then `finish`, then `usage`, then `error`.

## Usage can repeat

OpenAI sends one usage chunk at the end of the stream (with `stream_options.include_usage`). Some compatible servers send a `usage` object on every chunk (xAI's chat completions stream has been reported to do this): each `usage` event then carries the totals so far. Keep the latest `usage` event instead of adding them up.

## Errors in the stream

Some OpenAI-compatible servers report a failure after the HTTP status was already 200, as `data: {"error": {...}}`. The parser turns that into an `error` event and keeps going; it never throws. `message`, `errorType` (the provider's `type`) and `code` are included when the server sent them:

```ts
if (evt.type === "error") throw new Error(evt.message ?? "the stream reported an error");
```

An `error` that is a non-empty string or an object counts, even an empty object; `null`, `false` and `""` do not, because some servers send `"error": null` on every chunk. Check the HTTP status before reading the stream (the examples above do: a failed request returns a JSON body with no `data:` lines, which parses to no events at all, so an unchecked error looks like an empty answer), and treat a stream that ends without a `done` event as incomplete. Named SSE events (`event: error`) are not read, because `event:` lines are ignored.

## Skipped lines

Malformed `data:` lines are not fatal, but they are not silent either. Pass an `onSkippedLine` callback to every parse and flush function to log or count them:

```ts
parseOpenAiSseChunk(chunk, buf, decoder, {
  onSkippedLine: ({ line, reason }) => console.warn(`skipped (${reason}): ${line}`),
});
```

`reason` is `"invalid-json"`, `"not-an-object"`, `"too-deep"`, `"invalid-control"`, `"missing-type"` (Anthropic and Responses), `"invalid-tool-call-index"` (OpenAI only, for one entry of a line), `"non-primary-choice"` (OpenAI only, once per line) or `"line-too-long"` (see "Line length limit"). Blank lines, comments, `event:` lines and `[DONE]` are not reported. An exception thrown by the callback propagates to the caller.

Parsed objects are copied so keys named `__proto__`, `constructor` and `prototype` stay own properties and cannot change `Object.prototype`. A raw NUL, other C0 byte or DEL on a `data:` line is skipped as `"invalid-control"`; an escaped control inside a JSON string (`\u0000`) stays plain data. Public parse and flush functions throw a `TypeError` when `chunk`, `buf`, `line` or `decoder` is the wrong type.

## Line length limit

A server that never sends a newline would otherwise make `newBuf` grow without bound. Every parse and flush function therefore accepts `maxLineLength` (in characters, default 8 MiB, `Infinity` to turn it off):

```ts
import type { ParseOptions } from "sovereign-llm-stream-parsers";

const options: ParseOptions = { maxLineLength: 1_000_000, onSkippedLine: ({ reason }) => console.warn(reason) };
parseOpenAiSseChunk(chunk, buf, decoder, options);
```

A longer line is dropped without being parsed and reported once with the reason `"line-too-long"`, whichever way the stream is cut into chunks. Its `line` is only the first 200 characters. While such a line is still arriving, `newBuf` holds at most `maxLineLength + 1` characters, and everything up to the next newline is discarded, so the tail of a dropped line is never parsed as if it were a line of its own. Pass the same value to every call on a stream, flush included. A value below 1 or not a number throws a `RangeError`.

## Streams: async iteration and TransformStream

The chunk functions leave `buf` and the decoder to the caller. Two adapters keep that state for you. Both accept a `ReadableStream` of bytes or strings (a `fetch` response body is one), an async iterable (a Node.js readable, a generator) or an array of chunks, and string chunks are encoded as UTF-8. Pass `openAiSseParser` or `anthropicSseParser`, or your own `{ parse, flush }` pair.

```ts
import { iterateStream, openAiSseParser } from "sovereign-llm-stream-parsers";

const res = await fetch(url, options);
if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
for await (const event of iterateStream(res.body, openAiSseParser)) {
  if (event.type === "text") process.stdout.write(event.content);
}
```

```ts
import { anthropicSseParser, createParserTransformStream } from "sovereign-llm-stream-parsers";

const res = await fetch(url, options);
if (!res.ok) throw new Error("HTTP " + String(res.status));
if (!res.body) throw new Error("no body");
const events = res.body.pipeThrough(createParserTransformStream(anthropicSseParser));
for await (const event of events) console.log(event.type);
```

- Both flush at the end of the input, so a last line without a newline is not lost.
- `iterateStream` reads lazily, one chunk per step, so backpressure stays with the source. If you leave the loop early (`break`, or an exception in the body), it cancels a `ReadableStream` and releases its reader lock, or calls `return()` on an iterable. It does not flush in that case, because the stream did not end. A source error is rethrown, and the reader lock is released.
- `createParserTransformStream` returns a new `TransformStream` for each stream. Cancelling its readable side cancels the source, as with any `TransformStream`.
- Options (`onSkippedLine`, `maxLineLength`) go in the third argument of `iterateStream` and the second of `createParserTransformStream`.
- The adapter types name `ReadableStream` and `TransformStream`, which come from `@types/node` or from the `DOM` lib.

## Partial JSON

Streamed tool-call `arguments` are cut at arbitrary places, and a stream that stops at the token limit can end inside them. `parsePartialJson` reads such text without throwing:

```ts
import { parsePartialJson } from "sovereign-llm-stream-parsers";

const result = parsePartialJson('{"city":"Tok');
// { ok: true, value: { city: "Tok" }, complete: false }

const done = parsePartialJson('{"city":"Tokyo"}');
// { ok: true, value: { city: "Tokyo" }, complete: true }
```

- It handles unclosed objects, arrays and strings, a trailing comma at the end of the input, a dangling key or colon (dropped), and a number, `true`, `false` or `null` cut short. A partial string keeps what was decoded and drops an unfinished escape (a trailing backslash, or `\u` plus fewer than four hex digits) at its end. A partial number keeps its longest valid prefix (`1.` and `1e` give `1`); a bare `-` is dropped. A partial `tru` gives `true`.
- `complete` is `true` only when the input is one whole, valid JSON value. Use it before trusting the value as final.
- It returns `{ ok: false }` for malformed input (for example text after the value, `[1,,2]`, `[1,]`, a bad escape, a raw control character in a string), for empty input, for input longer than `maxLength` (default 8 MiB), and for nesting deeper than `maxDepth` (default 64, at most 1000). It never throws.
- Keys named `__proto__`, `constructor` and `prototype` become ordinary own properties, as with `JSON.parse`.
- It is not a JSON repair library: it does not fix quotes, comments, single quotes or trailing commas before a closing bracket.

## Tool calls

OpenAI-style streams deliver a tool call in pieces: the id and name first, then fragments of a JSON arguments string. `accumulateToolCallDelta` folds those pieces together, keyed by `index`, so parallel calls stay separate:

```ts
import {
  accumulateToolCallDelta,
  parseOpenAiSseChunk,
  type AccumulatedToolCall,
} from "sovereign-llm-stream-parsers";

const calls = new Map<number, AccumulatedToolCall>();
// ...inside the read loop above:
for (const evt of events) {
  if (evt.type === "tool_call") accumulateToolCallDelta(calls, evt);
}

// After the stream ends:
for (const call of calls.values()) {
  const args = JSON.parse(call.arguments); // raw JSON string; parse it yourself
  console.log(call.id, call.name, args);
}
```

Some servers send no `index` at all. Gemini's OpenAI-compatible endpoint is one: it sends each function call whole, in its own chunk, with an id (live streams in December 2026 used ids such as `call_8008299361198359249`) and no `index`. Such a delta has `indexMissing: true`, and `accumulateToolCallDelta` places it by id and name instead: a new id (or, without ids, a second name) starts a new call, a repeated id continues that call, and a fragment with neither continues the latest call. The map keys are then 0, 1, 2 in order of arrival. If you key calls by `evt.index` yourself, check `indexMissing` first.

`arguments` is the concatenated raw string and is never parsed for you. Models can emit invalid JSON, so wrap `JSON.parse` in a `try`/`catch`.

## Anthropic streams

```ts
import { flushAnthropicSse, parseAnthropicSseChunk } from "sovereign-llm-stream-parsers";

// Model: ANTHROPIC_MODEL if set; otherwise the first "haiku" model your account lists.
let model = process.env.ANTHROPIC_MODEL;
if (!model) {
  const list = await fetch("https://api.anthropic.com/v1/models", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
    },
  });
  if (list.ok) {
    const { data } = (await list.json()) as { data: { id: string }[] };
    model = data.map((m) => m.id).find((id) => id.includes("haiku"));
  }
}
if (!model) throw new Error("No model found: set ANTHROPIC_MODEL to a model id your account can use.");

const res = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-api-key": process.env.ANTHROPIC_API_KEY!,
    "anthropic-version": "2023-06-01",
  },
  body: JSON.stringify({
    model,
    max_tokens: 256,
    stream: true,
    messages: [{ role: "user", content: "Say hello." }],
  }),
});
if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const decoder = new TextDecoder();
let buf = "";
for await (const chunk of res.body) {
  const { events, newBuf } = parseAnthropicSseChunk(chunk, buf, decoder);
  buf = newBuf;
  for (const evt of events) {
    if (evt.type === "content_block_delta" && evt.delta.type === "text_delta") {
      process.stdout.write(evt.delta.text);
    }
  }
}
const tail = flushAnthropicSse(buf, decoder); // events left in the buffer, if any
```

Events are the JSON objects from the stream, typed as `AnthropicSseEvent`: `message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`, `ping` and `error`. The parser checks only that the JSON is an object with a string `type`. It does not validate the rest of the shape.

**Always write a `default` branch.** The API sends `ping` events at any point in a stream and may add event types, content block types and delta types. Anything the union does not list is passed through at runtime. Handle the events you care about and ignore the rest; do not end a `switch` with a check that the remaining type is `never`, because that makes a harmless new event throw in the middle of a stream.

```ts
switch (evt.type) {
  case "content_block_delta":
    if (evt.delta.type === "text_delta") process.stdout.write(evt.delta.text);
    break;
  case "error":
    throw new Error(evt.error?.message ?? "the stream reported an error");
  default:
    break; // ping, message_stop, and event types added later
}
```

A mid-stream failure is an `error` event, for example `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`, and the stop reason is `delta.stop_reason` of the `message_delta` event (`"end_turn"`, `"max_tokens"`, `"tool_use"`, ...). A stream that ends without `message_stop` is incomplete.

Anthropic tool use arrives as a `content_block_start` with `content_block.type === "tool_use"` followed by `input_json_delta` events and a `content_block_stop`. `accumulateToolCallDelta` is for OpenAI-style deltas only; for Anthropic use `accumulateAnthropicToolUse`, which keeps one entry per block `index`:

```ts
import { accumulateAnthropicToolUse, type AccumulatedAnthropicToolUse } from "sovereign-llm-stream-parsers";

const blocks = new Map<number, AccumulatedAnthropicToolUse>(); // one map per message
// ...inside the read loop above:
for (const evt of events) accumulateAnthropicToolUse(blocks, evt);

// After the stream ends:
for (const block of blocks.values()) {
  if (!block.complete || block.serverTool) continue; // cut off, or run by the API itself
  const input: unknown = JSON.parse(block.arguments || "{}");
  console.log(block.id, block.name, input);
}
```

`arguments` is the raw concatenated `partial_json`; it is not parsed for you, and a tool with no arguments leaves it empty, which is why the example falls back to `"{}"`. Models can emit invalid JSON, so wrap `JSON.parse` in a `try`/`catch`.

## Responses API streams (OpenAI & xAI)

Both OpenAI and xAI (Grok) stream `POST /v1/responses` as typed SSE events. `parseResponsesSseChunk` (or `responsesSseParser` with `iterateStream`) parses the core semantic events into typed shapes, normalizes `response.usage` on terminal events, preserves the full `response` object (including encrypted `reasoning` items needed for multi-turn requests), and passes any other valid event type through as `{ type: "unknown", eventType, raw }` so future server tools or annotations are never silently dropped.

```ts
import {
  accumulateResponsesFunctionCall,
  finalizeResponsesFunctionCalls,
  iterateStream,
  responsesSseParser,
  type AccumulatedResponsesFunctionCall,
} from "sovereign-llm-stream-parsers";

const calls = new Map<string, AccumulatedResponsesFunctionCall>();
let text = "";

for await (const event of iterateStream(response.body!, responsesSseParser)) {
  if (event.type === "response.output_text.delta") text += event.delta;
  if (event.type === "response.completed" && event.usage) {
    console.log(event.usage.inputTokens, event.usage.outputTokens, event.usage.reasoningTokens ?? 0);
  }
  accumulateResponsesFunctionCall(calls, event);
}

const completedCalls = finalizeResponsesFunctionCalls(calls);
```

## Native Google Gemini streams (`streamGenerateContent?alt=sse`)

`parseGeminiSseChunk` (or `geminiSseParser` with `iterateStream`) parses Gemini's native SSE format directly, preserving features that Gemini's OpenAI-compatible shim drops (`thought` parts, `thoughtsTokens`, `promptFeedback`, and structured `functionCall` parts).

```ts
import { geminiSseParser, iterateStream } from "sovereign-llm-stream-parsers";

for await (const event of iterateStream(response.body!, geminiSseParser)) {
  if (event.type === "thought") process.stderr.write(event.content);
  if (event.type === "text") process.stdout.write(event.content);
  if (event.type === "function_call") console.log(event.name, event.args);
  if (event.type === "prompt_feedback" && event.blockReason) {
    console.warn("Blocked:", event.blockReason);
  }
}
```

## Protocol-to-vendor compatibility

Parsers are organized by **wire protocol**, not by vendor, so compatible providers work out of the box without duplicate vendor wrappers:

| Protocol / Parser | Providers & Gateways |
| --- | --- |
| **OpenAI Chat Completions** (`openAiSseParser`) | OpenAI, DeepSeek (`reasoning_content`), Mistral (`reasoning`), Qwen, Groq, Ollama, vLLM, OpenRouter, xAI (legacy chat completions), Gemini (OpenAI-compat shim) |
| **Responses API** (`responsesSseParser`) | OpenAI (`POST /v1/responses`), xAI Grok (`POST /v1/responses`), Responses-compatible gateways |
| **Anthropic Messages** (`anthropicSseParser`) | Anthropic (`POST /v1/messages`) |
| **Gemini Native SSE** (`geminiSseParser`) | Google Gemini (`streamGenerateContent?alt=sse`) |

**Why AWS Bedrock is out of scope:** AWS Bedrock does not use Server-Sent Events; it uses AWS binary `application/vnd.amazon.eventstream` framing (4-byte length prefixes, binary headers, and two CRC32 checksums per frame). Keeping this library strictly SSE-only preserves a small, zero-dependency `TextDecoder` surface without mixing in a binary framing and CRC32 layer.

## API

- `parseOpenAiSseChunk(chunk, buf, decoder, options?)` returns `{ events: SseEvent[], newBuf }`
- `flushOpenAiSse(buf, decoder, options?)` returns `SseEvent[]`
- `parseAnthropicSseChunk(chunk, buf, decoder, options?)` returns `{ events: AnthropicSseEvent[], newBuf }`
- `flushAnthropicSse(buf, decoder, options?)` returns `AnthropicSseEvent[]`
- `parseAnthropicSseLine(line, options?)` returns `AnthropicSseEvent | null`
- `accumulateToolCallDelta(map, delta)` returns the updated `AccumulatedToolCall`
- `accumulateAnthropicToolUse(map, event)` returns the updated `AccumulatedAnthropicToolUse`, or `undefined` for an event that is not about a tool block
- `parseResponsesSseChunk(chunk, buf, decoder, options?)`, `flushResponsesSse(buf, decoder, options?)`, `parseResponsesSseLine(line, options?)` for OpenAI / xAI Responses API streams
- `accumulateResponsesFunctionCall(map, event)` and `finalizeResponsesFunctionCalls(map)` rebuild and order streamed Responses API `function_call` items
- `parseGeminiSseChunk(chunk, buf, decoder, options?)` and `flushGeminiSse(buf, decoder, options?)` for native Google Gemini `alt=sse` streams
- `iterateStream(source, parser, options?)` returns an `AsyncGenerator` of events; `createParserTransformStream(parser, options?)` returns a `TransformStream` from chunks to events; `openAiSseParser`, `responsesSseParser`, `anthropicSseParser`, and `geminiSseParser` are the parser pairs to pass
- `parsePartialJson(text, options?)` returns `{ ok: true, value, complete }` or `{ ok: false }`

- `buildFeedbackReport(input, context)`, `feedbackUrl(report)`, `redactText(text)` and `detectContext(name, version)` build a redacted bug report or feature request and its pre-filled GitHub link; see "Report a bug or request a feature"

All event, option and helper types are exported. `decoder` is typed as `StreamDecoder`, the part of `TextDecoder` that is used. Every export has TSDoc.

## Provider notes

What each provider's stream looks like, as far as the fixtures cover it. `test/fixtures/providers.ts` is rebuilt from provider documentation and public bug reports. `test/fixtures/live/` holds Anthropic (`claude-haiku-5-5`), Gemini (`gemini-3.5-flash-lite`, OpenAI-compatible endpoint), OpenAI (`gpt-6-luna`) and xAI (`grok-4.3`) streams recorded from the live APIs on 2026-12-12: text, one tool call and three parallel tool calls, replayed under every chunking. Treat this as a guide and check a real stream before relying on a detail.

| Provider | What to expect |
| --- | --- |
| OpenAI | Text and tool call deltas, a `finish` event, then (with `stream_options.include_usage`) one `usage` chunk with empty `choices`, then `[DONE]`. |
| xAI (chat completions) | `usage` only when requested: live `grok-4.3` streams on 2026-12-12 sent none by default and one usage chunk at the end with `stream_options: { include_usage: true }`. Older reports had usage on every chunk, so keep the latest `usage` event rather than adding them up. `reasoning_content` deltas are emitted as `{ type: "reasoning", content }` events without leaking into `text`. A tool call arrives whole in one chunk. For xAI's preferred `POST /v1/responses` stream (including encrypted reasoning items), use `parseResponsesSseChunk` / `responsesSseParser`. |
| Gemini (OpenAI-compatible endpoint) | Tool calls have no `index`, so the events carry `indexMissing: true` and `accumulateToolCallDelta` places them by id. A function call is followed by `finish_reason: "stop"`, not `"tool_calls"`: decide whether to run tools by whether any call was accumulated, not by the reason. Gemini 3 models also attach `extra_content.google.thought_signature` to the first call of a turn; the parser does not surface it, so if you send the calls back for another turn, read it from the raw line yourself. For Gemini's native `streamGenerateContent?alt=sse` format (including `thought` parts and `promptFeedback`), use `parseGeminiSseChunk` / `geminiSseParser`. |
| Anthropic | `ping` events anywhere, an `error` event (for example `overloaded_error`) in place of the rest of the stream, and no `[DONE]`: the stream ends after `message_stop`. |

## Limitations

- **Not a general SSE client.** It reads `data:` lines only. It ignores `event:`, `id:` and `retry:` fields, and it does not join multi-line `data:` events, reconnect, or handle HTTP errors or retries.
- **Choice 0 only.** The OpenAI parser reads the choice whose `index` is 0 (or that has no numeric `index`), including its `finish_reason`. Other choices of a stream requested with `n > 1` are dropped, and each line that had one is reported through `onSkippedLine` as `"non-primary-choice"`. They are not demultiplexed.
- **Skipping, not failing.** Malformed `data:` lines, and lines longer than `maxLineLength`, are dropped. They are reported only if you pass `onSkippedLine`.
- **Errors are events, not exceptions.** A mid-stream `data: {"error": ...}` becomes an `error` event (see "Errors in the stream"), but `event: error` lines are ignored, and the parser does not stop after an error or after `[DONE]`.
- **Shape checks are shallow.** The OpenAI parser reads the fields it needs and ignores wrongly typed ones. The Anthropic parser checks only for an object with a string `type`.
- **Provider coverage.** The parsers cover four SSE protocols: OpenAI Chat Completions (with `reasoning_content` / `reasoning`), OpenAI / xAI Responses API, Anthropic Messages, and native Google Gemini (`alt=sse`). Non-SSE binary protocols such as AWS Bedrock (`application/vnd.amazon.eventstream`) are intentionally out of scope. OpenAI-compatible servers that deviate from the wire format may not parse.
- **Partly checked against live APIs.** Besides hand-written fixtures that follow the documented formats, the tests replay streams recorded from the live Anthropic, Gemini (OpenAI-compatible), OpenAI and xAI APIs on 2026-12-12. Providers change their streams; a recording shows what one model sent on one day.
- **Gemini thought signatures are not surfaced.** `extra_content` on a Gemini tool call is dropped, including the `thought_signature` that Gemini 3 asks you to send back with the call on the next turn.

## Report a bug or request a feature

```sh
npx sovereign-llm-stream-parsers feedback
```

If the package is not installed in the current project, run `npx github:ShatteredSovereign/sovereign-llm-stream-parsers feedback` instead.

It asks what went wrong (or what you would like), drafts the issue with your package, Node.js and operating system versions, and opens a pre-filled GitHub issue. You read it, edit it and submit it from your own GitHub account. The tool sends nothing itself: no telemetry, no server and no token.

Before the draft is shown, home-directory paths, API keys and tokens, e-mail addresses and environment-variable values are removed. That is pattern matching, so it can miss an unusual secret: read the draft before you submit it.

Useful options: `--bug` or `--feature`, `--title`, `--message`, `--error-file <path>` (attach a log), `--out <path>` (save the full text), `--no-open` (print the link only) and `--help`. In code, `buildFeedbackReport()` and `feedbackUrl()` do the same job and return the link without opening anything.

When a person runs `--help` or `feedback --help` in a terminal, the help ends with a link to star the project on GitHub and a link to the issue tracker, and an interactive `feedback` draft ends with one line pointing to the repository. These lines are left out when output is piped or redirected, when standard input or output is not a terminal, when a CI variable (`CI`, `CONTINUOUS_INTEGRATION`, `GITHUB_ACTIONS`, `BUILD_NUMBER` or `TF_BUILD`) is set, and when `--json` or `--format json` or `--format sarif` is given. Running the command with no arguments shows the same help. Importing the library prints nothing, and there is no install script.

## Development

```sh
npm install
npm run verify   # typecheck, lint, tests with coverage, build
```

Individual steps: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:coverage`, `npm run build`. CI runs them on Node 22 and 24, on Linux, macOS and Windows. See [CONTRIBUTING.md](CONTRIBUTING.md) for the module layout and standards.

### Fresh-install smoke test

`npm run smoke` installs the package the way a new user would (an `npm pack` of this checkout, into an empty project with an empty npm cache), runs `scripts/smoke/scenario.mjs` against the installed copy and type-checks `scripts/smoke/consumer.ts` against its published types. `SMOKE_SOURCE=github npm run smoke` installs from GitHub instead (`SMOKE_REF=<branch>` to pick a branch), which is exactly what the Install section above does. It needs network access to the npm registry.

## Comparison

Versions checked on npm on 2026-12-21: `eventsource-parser` 4.1.3, `ai` 7.1.17, `llm-sse` 0.5.0, `partial-json` 0.1.7 (the package of [promplate/partial-json-parser-js](https://github.com/promplate/partial-json-parser-js)). Features are taken from each package's published README and type declarations.

| | This package | [eventsource-parser](https://github.com/rexxars/eventsource-parser) | [Vercel AI SDK (`ai`)](https://github.com/vercel/ai) | [llm-sse](https://github.com/slegarraga/llm-sse) | [partial-json](https://github.com/promplate/partial-json-parser-js) |
| --- | --- | --- | --- | --- | --- |
| Scope | SSE parsing for OpenAI-compatible chat completions and Anthropic Messages, tool-call accumulation, partial JSON | General SSE framing | Full AI toolkit: model calls, streaming, tools, agents, UI streams | SSE parsing for OpenAI chat completions and Responses, Anthropic and Gemini, normalized to one event shape | Partial JSON parsing only |
| Runtime dependencies | None | None | `@ai-sdk/gateway`, `@ai-sdk/provider`, `@ai-sdk/provider-utils`; `zod` as a peer | None | None |
| Provider-aware events | Yes, one event type per provider | No: gives `data`, `event`, `id` strings | Yes, inside its own streaming API | Yes, unified across four formats | No |
| Tool-call accumulation | Yes, OpenAI-style deltas and Anthropic `tool_use` | No | Yes | Yes (`collectStream`) | No |
| Async iteration over a stream | Yes (`iterateStream`) | Through its `TransformStream` | Yes | Yes: parsers take a source and return an async generator | No |
| `TransformStream` adapter | Yes (`createParserTransformStream`) | Yes (`eventsource-parser/stream`, `EventSourceParserStream`, takes decoded strings) | Yes, internally | Not in its public exports | No |
| Partial JSON | Yes (`parsePartialJson`, returns a result, never throws) | No | Yes (`parsePartialJson`, async, returns a `state`) | No | Yes (`parse`, throws on empty or malformed input) |
| Multi-line `data:`, `id:`, `retry:` | No | Yes | Not checked | Not checked | Not applicable |
| CommonJS build | No, ESM only | ESM | ESM | Yes | Yes |

When to pick which:

- **eventsource-parser** if you need full SSE framing for any kind of server-sent events, not LLM-specific events.
- **The Vercel AI SDK** if you want a whole client that calls models, runs tools and streams to a UI. It is much larger than a parser.
- **llm-sse** if you want one unified event shape across providers. This package covers all four SSE formats (OpenAI Chat Completions, Responses API, Anthropic Messages, and native Gemini) while staying close to each protocol's wire shape.
- **partial-json** if you only need partial JSON and are fine with exceptions and a smaller feature set around it.
- **This package** if you want small, dependency-free parsers for OpenAI Chat Completions, OpenAI/xAI Responses API, Anthropic Messages, and native Gemini SSE streams, with tool-call accumulators, stream adapters, and partial JSON in one place.

## Prior art and credits

This package is one small tool among several for the same job, and it borrows from the people who got there first. If one of these fits your case better, use it.

- [eventsource-parser](https://github.com/rexxars/eventsource-parser) by Espen Hovlandsdal is the widely used SSE framing parser. It implements the full SSE field set (multi-line `data:`, `id:`, `retry:`) that this package deliberately skips, and its `maxBufferSize` option shows how to bound memory on streams you do not control.
- The [OpenAI Node SDK](https://github.com/openai/openai-node) is the full client. It turns mid-stream error payloads into exceptions and tracks `finish_reason`, and it was the reference for how this package should treat both.
- The [Vercel AI SDK](https://github.com/vercel/ai) has a streaming tool-call tracker for OpenAI-compatible deltas, the same job as `accumulateToolCallDelta` with more policy around ids and validation.
- [llm-sse](https://github.com/slegarraga/llm-sse) by Santiago Legarraga covers a wider scope: OpenAI (chat completions and Responses), Anthropic and Gemini, normalized into one event type. This package stays closer to each provider's wire shape and covers fewer providers.

Mistakes and omissions here are this package's own. Corrections are welcome as issues.

## Conformance

Versioned cross-language JSON conformance vectors live in [`conformance/`](conformance/README.md) and are verified in CI via `test/conformance.test.ts`.

## License

MIT. Copyright (c) 2026 Infinite Systems LLC. See [LICENSE](LICENSE).

### Updating (zero telemetry)

- **Manual check**: `check-update [--json]` queries the npm registry once when you run it. Nothing checks in the background or at startup.
- **Explicit opt-in upgrade**: `update [--dry-run] [--json]` or `check-update --apply [--dry-run] [--json]` detects global npm/pnpm/yarn/bun installs and upgrades via direct argument list (no shell). Local `node_modules`, `npx` caches, and source checkouts are never modified; the exact upgrade command is printed instead.
- **Offline build-age hint**: when a build is more than 90 days past its release date, interactive terminals receive one neutral stderr line suggesting `check-update`. Zero network calls, zero state files, and strictly suppressed in CI, non-TTY pipes, `--json`, `--format=json`, `--quiet`, or when `NO_UPDATE_NOTIFIER=1` is set.

## More from Tyler

Other open-source projects by [Tyler Tolbert](https://github.com/ShatteredSovereign):

- [sovereign-ooxml-text-extract](https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract): plain text from .docx, .xlsx and .pptx files, with no runtime dependencies and limits on hostile archives.
- [sovereign-pdf-extract](https://github.com/ShatteredSovereign/sovereign-pdf-extract): local-first PDF and offline OCR text extraction with deterministic review flags.
- [sovereign-repo-guardrails](https://github.com/ShatteredSovereign/sovereign-repo-guardrails): secret scan, dead exports, dependency audit and code-smell ratchets for a repository.
- [sovereign-accounting](https://github.com/ShatteredSovereign/sovereign-accounting): local-first double-entry bookkeeping CLI where agents propose, code checks, and only people sign.
- [sovereign-mcp-auditor](https://github.com/ShatteredSovereign/sovereign-mcp-auditor): MCP traffic logging, latency and error reporting per server, and pattern scanning of local MCP server source.

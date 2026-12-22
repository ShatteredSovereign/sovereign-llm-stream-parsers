# sovereign-llm-stream-parsers

[![npm](https://img.shields.io/npm/v/sovereign-llm-stream-parsers.svg)](https://www.npmjs.com/package/sovereign-llm-stream-parsers)
[![CI](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Small, dependency-free parsers for the Server-Sent Events (SSE) streams that LLM APIs return. They turn raw response bytes into typed events, and they include a helper that rebuilds streamed tool calls.

- OpenAI-compatible chat completion streams (text, tool calls, finish reason, usage, errors, `[DONE]`)
- Anthropic Messages API streams (typed events)
- Tool-call accumulators for OpenAI-style deltas and Anthropic `tool_use` blocks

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

A seeded benchmark feeds 227,187 damaged streams (1-byte and random chunks, emoji and CJK cut in half, CRLF and lone-CR framing, connections that die mid-event, garbled events, tool-call arguments cut by the token limit) to this library and to two naive split-and-`JSON.parse` readers. The library failed none of them. The benchmark also found a bug in 0.4.1, where a stream framed with lone CR line endings produced no events at all. It is fixed on `main` and ships with the next release. Throughput, memory and the exact method are in the [stress report](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers/blob/main/docs/benchmarks/2026-12-21-stream-stress/report.md), and you can rerun everything with `npm run bench`.

## Install

```sh
npm install sovereign-llm-stream-parsers
```

To try the unreleased `main` branch, install from Git (npm builds it on install):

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
- A `data:` line whose JSON is invalid, is not an object, or (Anthropic) has no string `type` is skipped. Pass `onSkippedLine` to see each one (see "Skipped lines").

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

`reason` is `"invalid-json"`, `"not-an-object"`, `"missing-type"` (Anthropic only), `"invalid-tool-call-index"` (OpenAI only, for one entry of a line), `"non-primary-choice"` (OpenAI only, once per line) or `"line-too-long"` (see "Line length limit"). Blank lines, comments, `event:` lines and `[DONE]` are not reported. An exception thrown by the callback propagates to the caller.

## Line length limit

A server that never sends a newline would otherwise make `newBuf` grow without bound. Every parse and flush function therefore accepts `maxLineLength` (in characters, default 8 MiB, `Infinity` to turn it off):

```ts
import type { ParseOptions } from "sovereign-llm-stream-parsers";

const options: ParseOptions = { maxLineLength: 1_000_000, onSkippedLine: ({ reason }) => console.warn(reason) };
parseOpenAiSseChunk(chunk, buf, decoder, options);
```

A longer line is dropped without being parsed and reported once with the reason `"line-too-long"`, whichever way the stream is cut into chunks. Its `line` is only the first 200 characters. While such a line is still arriving, `newBuf` holds at most `maxLineLength + 1` characters, and everything up to the next newline is discarded, so the tail of a dropped line is never parsed as if it were a line of its own. Pass the same value to every call on a stream, flush included. A value below 1 or not a number throws a `RangeError`.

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

## API

- `parseOpenAiSseChunk(chunk, buf, decoder, options?)` returns `{ events: SseEvent[], newBuf }`
- `flushOpenAiSse(buf, decoder, options?)` returns `SseEvent[]`
- `parseAnthropicSseChunk(chunk, buf, decoder, options?)` returns `{ events: AnthropicSseEvent[], newBuf }`
- `flushAnthropicSse(buf, decoder, options?)` returns `AnthropicSseEvent[]`
- `parseAnthropicSseLine(line, options?)` returns `AnthropicSseEvent | null`
- `accumulateToolCallDelta(map, delta)` returns the updated `AccumulatedToolCall`
- `accumulateAnthropicToolUse(map, event)` returns the updated `AccumulatedAnthropicToolUse`, or `undefined` for an event that is not about a tool block

- `buildFeedbackReport(input, context)`, `feedbackUrl(report)`, `redactText(text)` and `detectContext(name, version)` build a redacted bug report or feature request and its pre-filled GitHub link; see "Report a bug or request a feature"

All event, option and helper types are exported. `decoder` is typed as `StreamDecoder`, the part of `TextDecoder` that is used. Every export has TSDoc.

## Provider notes

What each provider's stream looks like, as far as the fixtures cover it. `test/fixtures/providers.ts` is rebuilt from provider documentation and public bug reports. `test/fixtures/live/` holds Anthropic (`claude-haiku-5-5`), Gemini (`gemini-3.5-flash-lite`, OpenAI-compatible endpoint), OpenAI (`gpt-6-luna`) and xAI (`grok-4.3`) streams recorded from the live APIs on 2026-12-12: text, one tool call and three parallel tool calls, replayed under every chunking. Treat this as a guide and check a real stream before relying on a detail.

| Provider | What to expect |
| --- | --- |
| OpenAI | Text and tool call deltas, a `finish` event, then (with `stream_options.include_usage`) one `usage` chunk with empty `choices`, then `[DONE]`. |
| xAI (chat completions) | `usage` only when requested: live `grok-4.3` streams on 2026-12-12 sent none by default and one usage chunk at the end with `stream_options: { include_usage: true }`. Older reports had usage on every chunk, so keep the latest `usage` event rather than adding them up. `reasoning_content` deltas are not turned into events, so a chunk with only reasoning yields nothing. A tool call arrives whole in one chunk. xAI's documentation calls this endpoint legacy; the Responses API stream it prefers is not parsed here. |
| Gemini (OpenAI-compatible endpoint) | Tool calls have no `index`, so the events carry `indexMissing: true` and `accumulateToolCallDelta` places them by id. A function call is followed by `finish_reason: "stop"`, not `"tool_calls"`: decide whether to run tools by whether any call was accumulated, not by the reason. Gemini 3 models also attach `extra_content.google.thought_signature` to the first call of a turn; the parser does not surface it, so if you send the calls back for another turn, read it from the raw line yourself. Gemini's native `streamGenerateContent` format is not parsed. |
| Anthropic | `ping` events anywhere, an `error` event (for example `overloaded_error`) in place of the rest of the stream, and no `[DONE]`: the stream ends after `message_stop`. |

## Limitations

- **Not a general SSE client.** It reads `data:` lines only. It ignores `event:`, `id:` and `retry:` fields, and it does not join multi-line `data:` events, reconnect, or handle HTTP errors or retries.
- **Choice 0 only.** The OpenAI parser reads the choice whose `index` is 0 (or that has no numeric `index`), including its `finish_reason`. Other choices of a stream requested with `n > 1` are dropped, and each line that had one is reported through `onSkippedLine` as `"non-primary-choice"`. They are not demultiplexed.
- **Skipping, not failing.** Malformed `data:` lines, and lines longer than `maxLineLength`, are dropped. They are reported only if you pass `onSkippedLine`.
- **Errors are events, not exceptions.** A mid-stream `data: {"error": ...}` becomes an `error` event (see "Errors in the stream"), but `event: error` lines are ignored, and the parser does not stop after an error or after `[DONE]`.
- **Shape checks are shallow.** The OpenAI parser reads the fields it needs and ignores wrongly typed ones. The Anthropic parser checks only for an object with a string `type`.
- **Provider coverage.** The parsers handle the OpenAI chat completions and Anthropic Messages stream formats. They do not cover the OpenAI Responses API stream, Gemini's native format, or reasoning-specific fields beyond what the types list. OpenAI-compatible servers that deviate from the format may not parse.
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

## Development

```sh
npm install
npm run verify   # typecheck, lint, tests with coverage, build
```

Individual steps: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:coverage`, `npm run build`. CI runs them on Node 22 and 24, on Linux, macOS and Windows. See [CONTRIBUTING.md](CONTRIBUTING.md) for the module layout and standards.

### Fresh-install smoke test

`npm run smoke` installs the package the way a new user would (an `npm pack` of this checkout, into an empty project with an empty npm cache), runs `scripts/smoke/scenario.mjs` against the installed copy and type-checks `scripts/smoke/consumer.ts` against its published types. `SMOKE_SOURCE=github npm run smoke` installs from GitHub instead (`SMOKE_REF=<branch>` to pick a branch), which is exactly what the Install section above does. It needs network access to the npm registry.

## Prior art and credits

This package is one small tool among several for the same job, and it borrows from the people who got there first. If one of these fits your case better, use it.

- [eventsource-parser](https://github.com/rexxars/eventsource-parser) by Espen Hovlandsdal is the widely used SSE framing parser. It implements the full SSE field set (multi-line `data:`, `id:`, `retry:`) that this package deliberately skips, and its `maxBufferSize` option shows how to bound memory on streams you do not control.
- The [OpenAI Node SDK](https://github.com/openai/openai-node) is the full client. It turns mid-stream error payloads into exceptions and tracks `finish_reason`, and it was the reference for how this package should treat both.
- The [Vercel AI SDK](https://github.com/vercel/ai) has a streaming tool-call tracker for OpenAI-compatible deltas, the same job as `accumulateToolCallDelta` with more policy around ids and validation.
- [llm-sse](https://github.com/slegarraga/llm-sse) by Santiago Legarraga covers a wider scope: OpenAI (chat completions and Responses), Anthropic and Gemini, normalized into one event type. This package stays closer to each provider's wire shape and covers fewer providers.

Mistakes and omissions here are this package's own. Corrections are welcome as issues.

## License

MIT. Copyright (c) 2026 Infinite Systems LLC. See [LICENSE](LICENSE).

# Roadmap

A map of what is in the tree, what is known to be missing, and what is worth doing next. It is a working list, not a promise of order or scope. The package is at version `0.4.2` on npm, and `v0.4.2` has a GitHub Release. Changes since then are listed under `[Unreleased]` in the changelog.

## Architecture

A small, zero-runtime-dependency TypeScript package that turns raw SSE bytes into typed events. Pure functions, no I/O. One `TextDecoder` per stream; leftover text (`buf` / `newBuf`) is passed in and out of every call; `flush*` runs once at the end so a last line without a newline is not lost. Non-`data:` lines are ignored. Bad `data:` JSON is skipped and, if the caller passes `onSkippedLine`, reported.

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Public façade. Re-exports only. |
| `src/types.ts` | Shared contract: `StreamDecoder`, `ParseResult`, `ParseOptions`, `SkippedLine`. |
| `src/framing.ts` | Internal. Turns decoded text into complete lines, keeps leftover buffering linear, and enforces `maxLineLength` (default 8 MiB), including discard-to-newline so a dropped tail cannot be parsed as a forged `data:` line. |
| `src/lines.ts` | Internal `data:` payload and JSON-object helpers. |
| `src/numbers.ts` | Internal. Reads server-controlled numbers safely (token counts, tool-call indexes). |
| `src/openai.ts` | OpenAI-compatible events and parse/flush: `text`, `tool_call`, `usage`, `finish`, `error`, `done`. |
| `src/anthropic.ts` | Anthropic events; the shape check is an object with a string `type`, then a type assertion. |
| `src/toolCalls.ts` | `accumulateToolCallDelta` for OpenAI-style fragments, keyed by `index`, or placed by id and name when the server sends none. |
| `src/anthropicToolUse.ts` | `accumulateAnthropicToolUse`: `tool_use` and `server_tool_use` inputs rebuilt from block events, keyed by block `index`. |
| `src/adapters.ts` | `iterateStream` and `createParserTransformStream`: feed a `ReadableStream` or an iterable through a parser pair, holding `buf` and the decoder. |
| `src/partialJson.ts` | `parsePartialJson`: iterative, depth- and size-capped reader for incomplete JSON. |

The chunk functions leave `buf` and `decoder` to the caller. `iterateStream` and `createParserTransformStream` hold both for callers who read a stream.

## What is covered

- Chunk independence: results do not depend on where the stream is split. Tests cover every chunk boundary of realistic transcripts.
- Linear buffering: a 2 MiB line arriving in 64-byte chunks parses in tens of milliseconds, and a test guards the time budget.
- Bounded memory: lines over `maxLineLength` are skipped with the reason `"line-too-long"`, and the tail is discarded up to the next newline.
- Untrusted numbers: token counts are clamped to whole numbers from 0 to `Number.MAX_SAFE_INTEGER`; an invalid tool-call `index` is skipped with the reason `"invalid-tool-call-index"`.
- OpenAI mid-stream errors surface as an `error` event, and `finish_reason` surfaces as a `finish` event. Adding these members to the event union is a behaviour change for exhaustive `switch` statements, and the README says so.
- A fresh-install smoke test packs the package, installs it into an empty project, and streams realistic OpenAI and Anthropic transcripts through it, over HTTP and at every chunk boundary.
- CI runs typecheck, lint, tests with a 100% coverage threshold, build and smoke on Ubuntu, macOS and Windows with Node 22 and 24.

## Known gaps

- The Anthropic parser has no equivalent of the OpenAI `error` and `finish` events. Its `error` event and `message_delta.delta.stop_reason` are typed and passed through as the API sends them, but this package does not yet turn them into normalized events.
- Callers of the chunk functions still thread `buf` and `decoder` themselves; the stream adapters do it for them.
- Very long lines still pay some string-concatenation overhead, though buffering is linear and bounded by `maxLineLength`. That is accepted for now.
- Extra OpenAI choices (`n > 1`) are dropped, and reported per line as `"non-primary-choice"`; they are not demultiplexed.
- The placement of tool-call deltas that have no `index` is a heuristic (new id or second name starts a call). A server that sends no index and reuses one id for two calls cannot be told apart.

## Deferred

- **Anthropic error and finish events**, with the same skip-or-event discipline as the OpenAI side.
- **A push-style stateful parser object** (`push`/`flush`), if callers want one besides the stream adapters. The pure functions stay.
- **Demultiplex `n > 1` choices.** They are reported now, not yet delivered.
- **Optional stop-at-`[DONE]`**, with a skip reason for trailing events. The official OpenAI SDK stops; this parser does not.
- **OpenAI Responses API**, `reasoning_content` / refusal fields, and Gemini. Look at llm-sse before inventing a third event union.
- **Opt-in join of multi-line SSE `data:` fields.** Default off, so current behaviour stays stable.
- **A smaller CI matrix** (for example Node 22/24 on Ubuntu, plus one Node version on macOS and Windows) if nine jobs per push becomes a burden.
- **Version bump and npm publish** of the `[Unreleased]` changes, when a release is decided.

## Suggested order

1. Anthropic mid-stream error and stop/finish surfacing, with tests for malformed payloads and chunk independence.
2. The stateful parse helper, so a typical `fetch` loop no longer holds `buf` and a decoder by hand. Done as stream adapters: `iterateStream` and `createParserTransformStream`.
3. `accumulateAnthropicToolUse`, and the missing-`index` overwrite gap.
4. Decide whether choices past the first, and lines after `[DONE]`, should be skipped visibly.
5. Only then consider Responses / reasoning / Gemini.

Each item should be its own branch and pull request, with tests for the worthwhile cases and honest docs.

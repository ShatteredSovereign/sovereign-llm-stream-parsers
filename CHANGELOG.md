# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0] - 2026-12-12

### Added

- Anthropic: `{ type: "ping" }` is now a member of `AnthropicSseEvent`. The API sends `ping` in ordinary streams, and the parser always yielded it, but the type did not list it, so a consumer's `switch` could not name it and a `never` check at the end of one threw on a normal stream.
- Anthropic types: `AnthropicContentBlock` (the `content_block` of `content_block_start`, now with `text`, `thinking`, `signature` and an `unknown` index signature for the rest), `AnthropicMessageDelta` and `KnownAnthropicBlockType`; the `citations_delta` delta; and the `server_tool_use` and `web_search_tool_result` block types.

### Changed

- **Type-level behavior change:** `AnthropicSseEvent` gains `ping`, so an exhaustive `switch` over `type` needs a new case (or, better, a `default`). `AnthropicBlockType` now also accepts any other string, because the API adds block types over time. `message_delta.delta.stop_reason` is typed `string | null`. Runtime behavior is unchanged.
- README: the Anthropic section now says to write a `default` branch, and shows the error and stop reason fields.

## [0.1.1] - 2026-12-12

### Added

- Provider regression fixtures (`test/fixtures/providers.ts`): Anthropic text, thinking, `tool_use`, server-tool and mid-stream `overloaded_error` transcripts, and OpenAI-compatible text, parallel tool call, mid-stream error, xAI (reasoning deltas, `usage` on every chunk) and Gemini (no tool-call `index`, `finish_reason: "stop"` after a function call) transcripts. They are reconstructed from provider documentation and public bug reports, not recorded from live calls.
- `test/provider-streams.test.ts` replays each transcript at every two-way byte split, one byte at a time, under 50 seeded random chunkings, with CRLF line endings, with keep-alive comments between every line, with no final newline and truncated mid-line. Every replay must produce the same events.
- `test/provider-stress.test.ts`: a 6 MiB delta under the default cap, a line over the cap followed by good lines, the same capped stream under 25 chunkings, 20,000 events in 1 to 512 byte chunks, a 4 MiB line in 16-byte chunks, and a bounded leftover buffer on a stream that never sends a newline.
- Documented in the README that the xAI chat completions stream reports `usage` on every chunk, so a caller must keep the latest usage event instead of adding them up.

### Changed

- The changelog now has a section per version. The earlier entries moved from `[Unreleased]` to `[0.1.0]`; the package has still not been published or tagged.

## [0.1.0] - unreleased

### Added

- `parseOpenAiSseChunk`, `parseAnthropicSseChunk` and `parseAnthropicSseLine` for OpenAI-compatible and Anthropic streams.
- `accumulateToolCallDelta` for rebuilding OpenAI-style tool calls.
- `flushOpenAiSse` and `flushAnthropicSse` to finish a stream and emit a final line that lacks a trailing newline.
- `onSkippedLine` option on every parse and flush function, reporting skipped `data:` lines with a reason.
- `npm run smoke`: a fresh-install smoke test that installs the packed package into an empty project and streams realistic OpenAI and Anthropic transcripts through it, over HTTP and at every chunk boundary.
- TSDoc on every export, strict TypeScript configuration, ESLint with a TSDoc requirement, coverage thresholds and CI on Node 22 and 24.
- CI also runs on macOS and Windows (the full matrix is 3 operating systems by 3 Node versions), and `.gitattributes` pins LF line endings so Windows checkouts match the lint and test expectations.
- `maxLineLength` option on every parse and flush function (default 8 MiB, `Infinity` to disable). A longer line is dropped, reported once through `onSkippedLine` with the new reason `"line-too-long"`, and its tail is discarded up to the next newline, so memory stays bounded and no part of a dropped line is parsed. The result does not depend on how the stream is chunked. **Behavior change:** a single line over 8 MiB used to be parsed and is now skipped; pass `Infinity` to keep the old behavior.
- OpenAI streams: a mid-stream `data: {"error": ...}` payload now produces an `error` event (`message`, `errorType`, `code`, each when present) instead of nothing. New exported type `SseError`; `SseEvent` gains it, so an exhaustive `switch` over `evt.type` needs a new case.
- OpenAI streams: the `finish_reason` of `choices[0]` (`"stop"`, `"length"`, `"tool_calls"`, `"content_filter"`, or any other non-empty string) now produces a `finish` event with `reason`. New exported type `SseFinish`; `SseEvent` gains it, so an exhaustive `switch` over `evt.type` needs a new case. Within one chunk the order is text and tool calls, finish, usage, error.
- README: a "Prior art and credits" section naming the libraries this one sits next to.

### Fixed

- Parsing one long line that arrives in many small chunks was quadratic (a 2 MiB line in 64-byte chunks took about 34 s; it now takes about 20 ms). The leftover text is no longer rescanned on every chunk. Results are unchanged. A test now guards the time budget.

### Changed

- Development dependencies: ESLint 9 → 10, `@eslint/js` 9 → 10, `eslint-plugin-jsdoc` 50 → 65 and `vite` 6 → 8. `eslint-plugin-jsdoc` 65 requires Node `^22.22.2 || >=24.15.0`, so working on the repository now needs Node 22.22.2 or newer (or 24.15+); the published package has no runtime dependencies and still supports 22.12. The code already passes the stricter ESLint 10 recommended rules, so no source change was needed.
- **Node 18 and 20 are no longer supported.** `engines.node` is now `>=22.12.0` and CI runs Node 22 and 24 on Ubuntu, macOS and Windows. Node 18 and 20 are past upstream end-of-life, and the test runner now needs 22.12.
- Development dependencies: vitest and `@vitest/coverage-v8` moved from 2.1 to 5.1.2 (with `vite` 6.4.6 as their peer) and `@types/node` to 22.x. `npm audit` on the full dependency tree now reports 0 vulnerabilities (it reported 10 in the test runner before, 3 of them critical), and CI runs it on every push. None of those advisories reached the published package, which has no runtime dependencies.
- A weekly Dependabot configuration (`.github/dependabot.yml`) proposes npm and GitHub Actions updates as pull requests.
- OpenAI `usage` events: `promptTokens` and `completionTokens` are now whole numbers from 0 to `Number.MAX_SAFE_INTEGER`, like `cachedTokens` already was. Before, a server could make them negative, fractional or `Infinity`.
- OpenAI tool calls: an entry whose `index` is a number but not a non-negative whole number (`-1`, `1.5`, `1e309`) is skipped and reported through `onSkippedLine` with the new reason `"invalid-tool-call-index"`, instead of becoming an accumulator key. A missing or non-numeric `index` is still read as 0.

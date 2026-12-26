# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Hostile-input guards on every SSE parser (OpenAI Chat Completions, Anthropic Messages, native Gemini, OpenAI/xAI Responses): `data:` payloads nested deeper than 64 levels are skipped as `"too-deep"`; a raw C0/DEL byte on a `data:` line is skipped as `"invalid-control"`; parsed objects are copied with `defineProperty` so `__proto__`, `constructor` and `prototype` stay own properties. Escaped controls inside JSON strings stay plain data.
- Public parse, flush and line entry points throw `TypeError` for a non-`Uint8Array` chunk, a non-string `buf` or `line`, or a decoder without `decode`.
- Dedicated fuzz and hostile-stream regression tests, plus built-binary CLI tests that invoke `dist/feedbackBin.js` with `process.execPath`.

### Changed

- The command line treats `help` as help, and `--help`, `-h`, `help`, `--version` and `-v` succeed only as the sole argument. Extra tokens, unknown flags and missing flag values exit 2 with a stderr message and no stack trace. The same rule applies to `feedback --help`, `check-update --help` and `update --help`.
- Process-level tests build with the local TypeScript compiler through `process.execPath` instead of spawning `npm`.

### Fixed

- `--help extra`, `-h extra`, `check-update --help extra` and `update --help --json` previously printed help and exited 0. They now exit 2.

## [0.7.0] - 2026-12-24

### Added

- Zero-telemetry update UX:
  - Offline build-age hint (`TOOL_RELEASE_DATE = "2026-12-24"`): emits one neutral stderr line pointing to `check-update` on interactive TTYs once a build is more than 90 days old; silent in CI, non-TTY pipes, `--json`, `--format=json`, `--quiet`, or with `NO_UPDATE_NOTIFIER`, with zero network calls, background watchers, or state files.
  - Explicit opt-in `update` and `check-update --apply` commands (with `--dry-run` and `--json`): detects global npm/pnpm/yarn/bun installs and upgrades via direct argument list (no shell), while leaving local `node_modules`, `npx` caches, and source checkouts untouched and printing the exact upgrade command instead.

## [0.6.0] - 2026-12-23

### Added

- **OpenAI / xAI Responses API parser** (`parseResponsesSseChunk`, `parseResponsesSseLine`, `flushResponsesSse`, `responsesSseParser`): typed events for response lifecycle (`response.created`, `response.queued`, `response.in_progress`, `response.completed`, `response.incomplete`, `response.failed` with normalized `usage` and preserved `response` payload for multi-turn encrypted reasoning items), output text & refusal deltas/done, output items, content parts, function-call argument deltas/done, reasoning summary & raw reasoning deltas/done, errors, and forward-compatible `unknown` passthrough for any other semantic event type.
- **Responses API function-call accumulator** (`accumulateResponsesFunctionCall`, `finalizeResponsesFunctionCalls`): rebuilds streamed `function_call` items across `output_item.added`, `function_call_arguments.delta/done`, and `output_item.done`, resilient to out-of-order or missing metadata.
- **Native Google Gemini SSE parser** (`parseGeminiSseChunk`, `flushGeminiSse`, `geminiSseParser`): parses `streamGenerateContent?alt=sse` chunks into typed `text`, `thought`, `function_call`, `finish`, `usage`, `prompt_feedback`, and `error` events.
- **Chat Completions reasoning deltas** (`SseReasoningDelta`): `parseOpenAiSseChunk` now emits `{ type: "reasoning", content }` from `delta.reasoning_content` (or `delta.reasoning` fallback when `reasoning_content` is absent), covering DeepSeek, Qwen, vLLM, Ollama, Mistral, xAI legacy chat completions, and OpenRouter without per-vendor parsers.
- **Stress benchmark coverage**: extended `scripts/benchmark.mjs` to test all four SSE protocols (OpenAI Chat Completions, Anthropic Messages, Responses API, and Google Gemini SSE) across 373,237 damaged/split streams with 0 library failures.
- Command line: `--version` and `-v` print the version from `package.json` and exit 0. Before, they printed the usage on standard error and exited 2.
- Repository: GitHub Actions in `.github/workflows` are pinned to full commit SHAs, with the version in a comment so Dependabot can update them.
- Repository: `.github/workflows/release.yml` publishes a `v*` tag to npm with provenance (`npm publish --provenance`) after checking that the tag matches `package.json` and running `verify` and `smoke`, then attaches the packed tarball to the GitHub Release. It uses npm trusted publishing (OIDC), which must be configured on npmjs.com before the first tagged release.
- Repository: `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `.github/PULL_REQUEST_TEMPLATE.md` and `llms.txt`.
- Repository: `CHANGELOG.md` is included in the npm package.
- `examples/`: a runnable Node.js example that uses the built package from a checkout.
- README: a "More from Tyler" section linking the GitHub profile and the other public repositories.
- CONTRIBUTING: documents the CI platform policy (Ubuntu and Windows required, macOS optional).
- Interactive command line: `--help` and `feedback --help` end with `Star it on GitHub` and `Send feedback` links, and an interactive `feedback` draft ends with one line pointing to the repository. The lines appear only for a person at a terminal. They are not printed when output is piped or redirected, when a CI variable is set, or with `--json` or `--format json|sarif`. Running the command with no arguments shows the same help. Library imports print nothing, and no install script was added.

### Changed
- Package keywords add `typescript`, `nodejs`, `zero-dependency`, `stream-parser`, `function-calling`, `partial-json` and `openai-compatible`, matching the GitHub topics.
- README: the opening sentence names TypeScript and `fetch` response bodies.
- `llms.txt`: adds When to use, When not to use, install with a minimal example, supported formats and limits, and sibling packages.

- Tests: the hostile-input timing checks in `test/partial-json-hostile.test.ts` compare a large input with a quarter-size one instead of a fixed wall-clock budget, so a busy machine no longer fails them while quadratic growth still does.
- Tests: the branch coverage threshold is 100%, matching the measured 100%.

### Fixed

- Feedback redaction: the home directory's trailing `/` and `\` characters are now trimmed by a linear scan instead of a `/[\\/]+$/` replace, which CodeQL flagged as polynomial (`js/polynomial-redos`). Results are unchanged.

## [0.5.0] - 2026-12-22

### Added

- `iterateStream(source, parser, options?)`: an async generator of parsed events over a `ReadableStream` (such as a `fetch` response body), an async iterable or an iterable of byte or string chunks. It reads lazily, flushes at the end of the input, and when the consumer stops early it cancels a `ReadableStream` and releases its lock, or calls `return()` on an iterable. A source error is rethrown and the lock released.
- `createParserTransformStream(parser, options?)`: a `TransformStream` from byte or string chunks to parsed events, flushing at the end of the input.
- `openAiSseParser` and `anthropicSseParser`: the parser pairs (`parse` and `flush`) to pass to the adapters. The `ChunkParser`, `StreamSource` and `StreamChunk` types are exported too.
- `parsePartialJson(text, options?)`: reads JSON that is cut off, as streamed tool-call arguments are, and returns `{ ok: true, value, complete }` or `{ ok: false }`. It never throws. It handles unclosed objects, arrays and strings, a trailing comma at the end of the input, dangling keys and colons, and numbers, `true`, `false` and `null` cut short. Nesting is capped at `maxDepth` (default 64) and input length at `maxLength` (default 8 MiB), so deeply nested or huge input returns `{ ok: false }` instead of overflowing the stack. Keys such as `__proto__` become own properties. Malformed input, including a trailing comma before a closing bracket, returns `{ ok: false }`.
- README: sections on the stream adapters and partial JSON, and a comparison table with `eventsource-parser`, the Vercel AI SDK, `llm-sse` and `partial-json`.

### Changed

- `package.json`: the description now names the stream adapters and `parsePartialJson`. The package does not parse NDJSON, and the description does not say it does.
- README: the stress-test section said the lone-CR fix "ships with the next release"; it shipped in 0.4.2.
- `docs/ROADMAP.md`: no longer says the package is at 0.4.0, unpublished and untagged, and no longer lists recorded live fixtures as missing (they are in `test/fixtures/live/`).

## [0.4.2] - 2026-12-21

### Fixed

- A stream framed with lone CR line endings produced no events. The SSE specification ends a line with LF, CRLF or a lone CR; the parsers only split on LF, so a CR-only stream never completed a line. Every parse and flush function now treats LF and CR each as a line end (the LF of a CRLF pair ends an empty line, which is ignored), however the stream is cut into chunks and with `maxLineLength` applied the same way. Found by the new stress benchmark: 600 of 600 lone-CR runs failed on 0.4.1 and 0 of 600 fail now. Tests: `test/line-endings.test.ts`.

### Added

- `npm run bench` (`scripts/benchmark.mjs`): a seeded stress benchmark with 227,187 runs over 1-byte and random chunking, every two-way split, emoji and CJK cut across chunks, LF, CRLF and CR framing, connections that die mid-event, garbled events and tool-call arguments cut by the token limit, plus throughput and memory, compared with two naive split-and-JSON.parse readers. The report and raw results are in `docs/benchmarks/2026-12-21-stream-stress/`. `npm run bench:check` runs only the correctness cases and exits 1 on any library failure; CI runs it on Ubuntu with Node 24.
- `scripts/recovery-demo.mjs` and `scripts/render-demo-gif.py`, which produce `docs/demo.gif` from real program output.
- `npx sovereign-llm-stream-parsers feedback`: drafts a bug report or feature request, with versions attached and home paths, keys, tokens, e-mail addresses and environment values removed, and opens a pre-filled GitHub issue for the user to review and submit. It sends nothing itself. The same is available in code as `buildFeedbackReport()`, `feedbackUrl()` and `redactText()`. The issue forms gained a link to it and an optional version field on feature requests. The package now has a `bin` entry that does only this.
- Tests that replay streams recorded from the live Anthropic Messages API (`claude-haiku-5-5`), Gemini's OpenAI-compatible endpoint (`gemini-3.5-flash-lite`), OpenAI chat completions (`gpt-6-luna`) and xAI chat completions (`grok-4.3`) on 2026-12-12: text, one tool call and three parallel tool calls, under every two-way split, one byte at a time and in random chunks (`test/fixtures/live/`).

### Changed

- README: badges, a demo GIF, a no-network quick start and a stress-test summary linking the benchmark report; the Install section now says `npm install sovereign-llm-stream-parsers` (the package has been on npm since 0.4.0 and the text still said it was not published).
- README: the OpenAI example's model discovery skips transcription, speech, audio, image and realtime models whose ids also contain "mini"; the plain "mini" rule picked `gpt-4o-mini-transcribe` live, and the chat endpoint answered HTTP 404 ("not a chat model").
- README: when `OPENAI_MODEL` / `ANTHROPIC_MODEL` is not set, the examples now ask the provider's model list (`/v1/models`) for a current model instead of sending no model, and throw an error naming the variable if that finds none. As first written, the examples sent no model when the variable was unset, and Anthropic answered HTTP 400.
- README and smoke script: no model id is typed any more. The OpenAI and Anthropic examples read the model from `OPENAI_MODEL` / `ANTHROPIC_MODEL` and point at each provider's model-list endpoint, so a retired id cannot sit in the docs again (the Anthropic example had called a retired model). The smoke scenario's canned payloads use a synthetic `smoke-fixture-model` label: it is replayed data, never sent to a provider.
- README: the OpenAI and Anthropic examples check `res.ok` before reading the stream. Run as written, the Anthropic example called a model retired on 2026-06-15, got a 404 JSON body, parsed it to no events and exited 0 with no output. Both now use current model ids.
- README: the `maxLineLength` options example is typed as `ParseOptions`; under `strict` its untyped callback parameter failed with TS7031.
- README: notes that `for await` over `res.body` needs `@types/node` or `DOM.AsyncIterable`, that live Gemini tool call ids look like `call_<digits>`, that Gemini 3 `thought_signature` is not surfaced, and which provider notes rest on live recordings.
- README: grok-4.3 sent no `usage` unless `stream_options.include_usage` was set, and then one usage chunk at the end, not usage on every chunk as the Provider notes said. The notes now say so.

## [0.4.1] - 2026-12-12

### Changed

- README: a "Provider notes" section summarizing the stream quirks the fixtures cover (xAI repeated usage and dropped reasoning, Gemini's missing tool call `index` and `stop` after a function call, Anthropic's `ping` and `error` events), with the caveat that the fixtures are not recorded live streams. Documentation only.

## [0.4.0] - 2026-12-12

### Added

- `accumulateAnthropicToolUse(map, event)` and the `AccumulatedAnthropicToolUse` type: rebuilds `tool_use` and `server_tool_use` inputs from `content_block_start`, `input_json_delta` and `content_block_stop` events, one entry per block `index`, with `complete` and `serverTool` flags. The input stays a raw JSON string. Until now the README told callers to do this by hand. Indexes, ids, names and fragments from the stream are checked before use.

## [0.3.0] - 2026-12-12

### Fixed

- OpenAI-compatible tool calls without an `index` no longer overwrite each other. Gemini's OpenAI-compatible endpoint sends each function call whole, with an id and no `index` (openai/openai-python#2806); the parser read every such call as index 0, so two parallel calls became one entry with the second id, the second name and the two argument strings joined (`{"a":1}{"b":2}`). A delta without a numeric `index` now carries `indexMissing: true`, and `accumulateToolCallDelta` places it by id and name: a new id starts a call, a repeated id continues it, a second name without ids starts a call, and a bare fragment continues the latest call.
- With `n > 1`, the parser read `choices[0]` of every chunk, but OpenAI streams the other choices as entries with a higher `index`, often one per chunk, so their text and finish reasons were mixed into choice 0. Only the choice whose `index` is 0 (or that has no numeric `index`) is read now.

### Added

- `SseToolCallDelta.indexMissing`: `true` when the stream carried no numeric `index` for the delta. Absent otherwise.
- Skip reason `"non-primary-choice"`, reported once per line that carried a choice other than choice 0.
- A Gemini parallel tool call fixture, and tests for both fixes.

### Changed

- **Behavior change:** a tool call whose `index` is a string or `null` used to be indistinguishable from index 0; the event now has `indexMissing: true`. `index` is still 0, so code that ignores the new field behaves as before for a single call.
- **Behavior change:** a line whose first `choices` entry has `index` other than 0 is no longer read as choice 0, and a line with several choices is reported through `onSkippedLine`. `SkipReason` gains a member, so an exhaustive `switch` over it needs a new case.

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

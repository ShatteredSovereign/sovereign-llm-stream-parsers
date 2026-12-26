# Contributing

## Setup

```sh
npm install
npm run verify
```

Working on this repository needs Node.js 22.22.2 or newer on the 22 line, or 24.15 or newer on the 24 line, because `eslint-plugin-jsdoc` 65 requires it (`^22.22.2 || >=24.15.0`; ESLint 10 alone needs 22.13). Node 23 and 24.0 to 24.14 are not supported for development. The published package has no runtime dependencies and depends on neither tool, so it still supports Node 22.12 (`engines.node`).

`verify` runs typecheck, lint (zero warnings allowed), tests with a coverage threshold, and the build. All four must pass before a change is merged. CI runs the same steps, plus `npm run smoke`, on Node 22 and 24 on Linux, macOS and Windows.

## CI platforms

Ubuntu and Windows are the required CI platforms: a pull request can merge only when `verify` passes on both, with Node 22 and 24. The macOS jobs run in the same matrix but are optional. GitHub's macOS runners often sit in a queue for a long time, so a pending or slow macOS job does not block a merge. A macOS failure is still looked at and fixed; it is not ignored. If macOS runs keep queueing, they can move to a scheduled run instead of every pull request.

## Module layout

| File | Responsibility |
| --- | --- |
| `src/index.ts` | The only public entry point. Re-exports the public API. |
| `src/types.ts` | Types shared by all parsers: `StreamDecoder`, `ParseResult`, `ParseOptions`, `SkippedLine`. |
| `src/openai.ts` | OpenAI-compatible stream: event types (text, tool call, finish, usage, error, done), `parseOpenAiSseChunk`, `flushOpenAiSse`. |
| `src/anthropic.ts` | Anthropic stream: event types, `parseAnthropicSseLine`, `parseAnthropicSseChunk`, `flushAnthropicSse`. |
| `src/toolCalls.ts` | `accumulateToolCallDelta` for OpenAI-style tool call deltas. |
| `src/anthropicToolUse.ts` | `accumulateAnthropicToolUse` for Anthropic `tool_use` blocks. |
| `src/feedback.ts` | Redaction, report building and the pre-filled issue link. Pure; no network. Its field ids must match `.github/ISSUE_TEMPLATE/*.yml` (a test checks this). |
| `src/feedbackCli.ts`, `src/feedbackSystem.ts`, `src/feedbackBin.ts` | The `feedback` command: flags and questions, then browser, `gh` and terminal glue. `feedbackBin.ts` is only the entry point. |
| `src/cliStarLinks.ts` | Decides whether interactive `--help`, `feedback --help` and `feedback` drafts show the Star/Feedback links. Silent for pipes, CI and machine-readable output. |
| `src/adapters.ts` | `iterateStream` and `createParserTransformStream`: adapters that hold `buf` and the decoder for a stream. |
| `src/partialJson.ts` | `parsePartialJson`: tolerant reader for incomplete JSON. |
| `src/framing.ts` | Internal. Turns decoded text into complete lines within the `maxLineLength` limit: where a line ends, the leftover buffer, and what happens to a line that is too long. Not exported from the package. |
| `src/numbers.ts` | Internal. Reads server-controlled numbers safely: `tokenCount` and `toolCallIndex`. Not exported from the package. |
| `src/lines.ts` | Internal `data:` payload and JSON-object helpers shared by the parsers. Not exported from the package. |
| `src/jsonSafe.ts` | Internal. Depth, control-character and prototype-safe JSON checks for SSE `data:` payloads. Not exported from the package. |
| `src/parseGuard.ts` | Internal. Fail-closed `TypeError` checks for public parse and flush arguments. Not exported from the package. |
| `src/cliDispatch.ts` | Internal. Classifies root CLI arguments so `--help` and `--version` reject trailing tokens. Not exported from the package. |

Tests live in `test/`, one file per concern. They use no mocks: every module is a pure function over bytes and strings.

## Standards

- **Pure modules.** No I/O, no globals, no module-level mutable state. Keep the public surface small.
- **Strict types.** TypeScript `strict` plus extra flags (see `tsconfig.json`), no `any`, explicit return types on functions, `import type` for types.
- **Documentation.** Every exported symbol has a TSDoc description (enforced by lint). Comments explain contracts and rationale, not history. No ticket IDs or dates in comments.
- **No silent failures.** Deliberately skipped input must be observable (see `onSkippedLine`). Every `catch` states why it is safe.
- **Complexity.** ESLint caps cyclomatic complexity at 12 and function length at 60 lines. Split before raising the cap.
- **Tests.** Every behaviour change comes with a test that fails on the old code. Cover error and skip paths. Coverage thresholds are enforced (see `vitest.config.ts`). Assert on output, not on internal calls.
- **Mechanical changes** (moves, renames, refactors) must not change any test expectation. Keep them separate from behaviour changes.
- **Formatting.** See `.editorconfig`: 2 spaces, LF, UTF-8, final newline.

## Adding a parser

1. Create `src/<provider>.ts` with its event types, a `parse<Provider>SseChunk` and a `flush<Provider>Sse`, built on `src/framing.ts` (chunk splitting and the line-length limit) and the helpers in `src/lines.ts`.
2. Re-export the public names from `src/index.ts`.
3. Add `test/<provider>.test.ts`, covering split chunks, malformed lines (with `onSkippedLine`) and flush.
4. Document it in the README API section and in `CHANGELOG.md`.

## Dependency updates

Dependabot (`.github/dependabot.yml`) opens weekly pull requests for npm development dependencies, grouped into one, and for GitHub Actions. CI checks them like any other change; nothing merges automatically. It skips major versions of `typescript` (typescript-eslint has to support a TypeScript major first) and `@types/node` (the types follow Node 22, the oldest supported version). Those move by hand, in a pull request of their own.

## Test-runner versions

vitest 5 needs Node 22.12 or later and takes `vite` as a peer dependency. `vite` is listed as a direct development dependency (`^8.4.1`), so the version the suite runs on is chosen here rather than by vitest; a Vite major moves in its own tested pull request.

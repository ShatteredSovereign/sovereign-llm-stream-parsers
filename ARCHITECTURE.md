# Architecture

`sovereign-llm-stream-parsers` is a zero-dependency TypeScript library for parsing Server-Sent Events (SSE) streams from LLM providers (OpenAI Chat Completions, OpenAI Responses API, Anthropic Messages, Google Gemini), plus partial JSON recovery and stream adapters.

## Module Layers

- **Entry (`src/index.ts`)**: Public API barrel re-exporting all parser functions, accumulators, partial JSON parser, stream adapters, and feedback helpers.
- **Framing & Line Primitives (`src/framing.ts`, `src/lines.ts`, `src/types.ts`)**: Chunk-to-line UTF-8 framing, `data:` payload extraction, safe JSON object parsing, and numeric clamping.
- **Provider Parsers (`src/openai.ts`, `src/anthropic.ts`, `src/gemini.ts`, `src/responses.ts`, `src/responsesTypes.ts`)**: Pure, stateless per-chunk SSE parsers with bounded error/skip reporting.
- **Tool-Call Accumulators & Partial JSON (`src/toolCalls.ts`, `src/anthropicToolUse.ts`, `src/responsesToolCalls.ts`, `src/partialJson.ts`, `src/partialJsonTokens.ts`)**: Incremental tool-call assembly and depth/length-bounded partial JSON parsing.
- **Stream Adapters (`src/streams.ts`)**: `ReadableStream` / `TransformStream` / async-iterable wrappers over the pure chunk parsers.
- **CLI & Feedback (`src/feedbackBin.ts`, `src/feedbackCli.ts`, `src/feedbackSystem.ts`, `src/feedback.ts`, `src/feedbackRedact.ts`, `src/cliStarLinks.ts`, `src/checkUpdate.ts`)**: Optional terminal `feedback` and `check-update` commands; isolated from core parsing.

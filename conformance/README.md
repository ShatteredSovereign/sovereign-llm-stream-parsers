# Conformance Suite

Versioned, cross-language JSON conformance vectors for `sovereign-llm-stream-parsers`.

Any implementation in TypeScript, Python, Rust, or Go can run these vectors to verify byte-for-byte parity on SSE framing, OpenAI/Anthropic event extraction, tool-call accumulation, skipped-line diagnostics, and tolerant partial JSON parsing.

## Layout

- `manifest.json`: suite metadata (`conformanceVersion: "1.0"`) and ordered list of cases (`happy`, `edge`, `hostile`).
- `cases/<id>/input.json`: deterministic, synthetic input payload and options.
- `cases/<id>/expected.json`: canonical expected JSON output.

## Operations

- `openai_sse`: feed `chunks` in order to the OpenAI-compatible SSE parser with `options`, then flush the tail buffer. Also verify that concatenating all `chunks` into a single chunk yields identical `events` and `skippedLines`. When `accumulateToolCalls` is true, also feed `tool_call` events into the tool-call accumulator in order.
- `anthropic_sse`: feed `chunks` in order to the Anthropic Messages SSE parser with `options`, then flush the tail buffer. Also verify single-chunk invariance. When `accumulateToolUse` is true, also feed events into the Anthropic tool-use accumulator in order.
- `partial_json`: pass `input` and `options` to the tolerant partial JSON parser and compare the returned `{ ok, value?, complete? }` result.

## Canonical JSON Rules

- UTF-8 encoded, 2-space indentation, trailing newline.
- No wall-clock timestamps, random IDs, or machine-specific paths.
- Omit `undefined` optional properties rather than serializing `null`, matching `JSON.stringify`.

## Chunk-Boundary Invariance

Concatenating `chunks` into a single chunk must produce identical `events` in the same order and the same multiset of `skippedLines`. Because framing (`line-too-long`) runs before per-line JSON parsing within each chunk, `line-too-long` callbacks for a single chunk may fire before parse-stage skip callbacks from the same chunk.

/** Tests for `delta.reasoning_content` and `delta.reasoning` in OpenAI Chat Completions streams. */
import { describe, expect, it } from "vitest";
import {
  flushOpenAiSse,
  iterateStream,
  openAiSseParser,
  parseOpenAiSseChunk,
  type SseEvent,
} from "../src/index.js";

const enc = new TextEncoder();

function parseStream(text: string): SseEvent[] {
  const decoder = new TextDecoder();
  const { events, newBuf } = parseOpenAiSseChunk(enc.encode(text), "", decoder);
  return [...events, ...flushOpenAiSse(newBuf, decoder)];
}

describe("OpenAI Chat Completions reasoning deltas", () => {
  it("emits reasoning events from delta.reasoning_content (DeepSeek / Qwen / vLLM / Ollama)", () => {
    const wire = [
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"Step 1: "}}]}',
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"check weather"}}]}',
      'data: {"choices":[{"index":0,"delta":{"content":"It is sunny."}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      "data: [DONE]",
      "",
    ].join("\n");

    expect(parseStream(wire)).toEqual([
      { type: "reasoning", content: "Step 1: " },
      { type: "reasoning", content: "check weather" },
      { type: "text", content: "It is sunny." },
      { type: "finish", reason: "stop" },
      { type: "done" },
    ]);
  });

  it("falls back to delta.reasoning when reasoning_content is absent or null (OpenRouter / Mistral)", () => {
    const wire = [
      'data: {"choices":[{"delta":{"reasoning":"Thinking via fallback"}}]}',
      'data: {"choices":[{"delta":{"reasoning_content":null,"reasoning":"Still thinking"}}]}',
      'data: {"choices":[{"delta":{"content":"Answer"}}]}',
      "",
    ].join("\n");

    expect(parseStream(wire)).toEqual([
      { type: "reasoning", content: "Thinking via fallback" },
      { type: "reasoning", content: "Still thinking" },
      { type: "text", content: "Answer" },
    ]);
  });

  it("prefers reasoning_content over reasoning when both are strings, and ignores empty or non-string values", () => {
    const wire = [
      'data: {"choices":[{"delta":{"reasoning_content":"primary","reasoning":"secondary"}}]}',
      'data: {"choices":[{"delta":{"reasoning_content":"","reasoning":"ignored-when-primary-present"}}]}',
      'data: {"choices":[{"delta":{"reasoning":""}}]}',
      'data: {"choices":[{"delta":{"reasoning":123}}]}',
      "",
    ].join("\n");

    expect(parseStream(wire)).toEqual([{ type: "reasoning", content: "primary" }]);
  });

  it("emits reasoning, text, and tool_call in order when present on the same delta", () => {
    const wire =
      'data: {"choices":[{"delta":{"reasoning_content":"Need weather","content":"Checking","tool_calls":[{"index":0,"id":"call_1","function":{"name":"weather","arguments":"{}"}}]}}]}\n\n';

    expect(parseStream(wire)).toEqual([
      { type: "reasoning", content: "Need weather" },
      { type: "text", content: "Checking" },
      {
        type: "tool_call",
        index: 0,
        id: "call_1",
        functionName: "weather",
        argumentsFragment: "{}",
      },
    ]);
  });

  it("survives 1-byte chunk splits across multi-byte UTF-8 and iterateStream", async () => {
    const wire = 'data: {"choices":[{"delta":{"reasoning_content":"思考中 🧠"}}]}\r\ndata: {"choices":[{"delta":{"content":"完了"}}]}';
    const bytes = enc.encode(wire);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));

    const events: SseEvent[] = [];
    for await (const event of iterateStream(chunks, openAiSseParser)) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "reasoning", content: "思考中 🧠" },
      { type: "text", content: "完了" },
    ]);
  });
});

/** Tests for how `parseOpenAiSseChunk` handles unusual but valid JSON shapes. */
import { describe, expect, it } from "vitest";
import { parseOpenAiSseChunk, type SseEvent } from "../src/index.js";

const enc = new TextEncoder();

/** Parse `data:` payloads (one per line) in a single chunk. */
function parsePayloads(...payloads: string[]): SseEvent[] {
  const sse = payloads.map((p) => `data: ${p}`).join("\n") + "\n";
  return parseOpenAiSseChunk(enc.encode(sse), "", new TextDecoder()).events;
}

describe("usage shapes", () => {
  it("defaults missing or non-numeric token counts to 0", () => {
    expect(parsePayloads('{"usage":{}}', '{"usage":{"prompt_tokens":"7","completion_tokens":null}}')).toEqual([
      { type: "usage", promptTokens: 0, completionTokens: 0 },
      { type: "usage", promptTokens: 0, completionTokens: 0 },
    ]);
  });

  it("ignores prompt_tokens_details that is not an object", () => {
    expect(parsePayloads('{"usage":{"prompt_tokens":3,"completion_tokens":1,"prompt_tokens_details":"x"}}')).toEqual([
      { type: "usage", promptTokens: 3, completionTokens: 1 },
    ]);
  });

  it("emits text, tool calls and usage from the same chunk, in that order", () => {
    const events = parsePayloads(
      '{"choices":[{"delta":{"content":"a","tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{}"}}]}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}',
    );
    expect(events.map((e) => e.type)).toEqual(["text", "tool_call", "usage"]);
  });
});

describe("tool call shapes", () => {
  it("skips tool_calls entries that are not objects", () => {
    expect(parsePayloads('{"choices":[{"delta":{"tool_calls":[null,5,"x"]}}]}')).toEqual([]);
  });

  it("falls back to index 0 and undefined fields for wrongly typed values", () => {
    const [event] = parsePayloads(
      '{"choices":[{"delta":{"tool_calls":[{"index":"1","id":7,"function":{"name":3,"arguments":{}}}]}}]}',
    );
    expect(event).toEqual({
      type: "tool_call",
      index: 0,
      indexMissing: true,
      id: undefined,
      functionName: undefined,
      argumentsFragment: undefined,
    });
  });

  it("treats a function field that is not an object as absent", () => {
    const [event] = parsePayloads('{"choices":[{"delta":{"tool_calls":[{"index":2,"id":"c","function":"x"}]}}]}');
    expect(event).toMatchObject({ type: "tool_call", index: 2, id: "c", functionName: undefined });
  });

  it("ignores a tool_calls value that is not an array", () => {
    expect(parsePayloads('{"choices":[{"delta":{"tool_calls":{"index":0}}}]}')).toEqual([]);
  });
});

describe("delta shapes", () => {
  it("ignores non-string content", () => {
    expect(parsePayloads('{"choices":[{"delta":{"content":5}}]}', '{"choices":[{"delta":{"content":null}}]}')).toEqual([]);
  });

  it("ignores a delta that is not an object, and a first choice that is not an object", () => {
    expect(parsePayloads('{"choices":[{"delta":"x"}]}', '{"choices":["x"]}')).toEqual([]);
  });
});

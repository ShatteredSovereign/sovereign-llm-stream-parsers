/** Tests for `parseOpenAiSseChunk`. */
import { describe, expect, it } from "vitest";
import { parseOpenAiSseChunk, type SseEvent } from "../src/index.js";

const encoder = new TextEncoder();

/** Create a Uint8Array from a string of SSE data. */
function sseBytes(data: string): Uint8Array {
  return encoder.encode(data);
}

/** Parse a complete SSE payload string in one shot. */
function parseAll(sseText: string): SseEvent[] {
  const decoder = new TextDecoder();
  const { events } = parseOpenAiSseChunk(sseBytes(sseText), "", decoder);
  return events;
}

describe("parseOpenAiSseChunk", () => {
  it("parses a simple text delta", () => {
    const events = parseAll('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "text", content: "Hello" });
  });

  it("parses multiple text deltas in one chunk", () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      'data: {"choices":[{"delta":{"content":" world"}}]}',
      "",
    ].join("\n");
    const events = parseAll(sse);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: "text", content: "Hello" });
    expect(events[1]).toEqual({ type: "text", content: " world" });
  });

  it("parses the [DONE] sentinel", () => {
    const events = parseAll("data: [DONE]\n\n");
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "done" });
  });

  it("skips non-data lines", () => {
    const sse = [
      ": keep-alive comment",
      'data: {"choices":[{"delta":{"content":"Hi"}}]}',
      "event: message",
      "",
    ].join("\n");
    const events = parseAll(sse);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "text", content: "Hi" });
  });

  it("skips invalid JSON lines", () => {
    const sse = [
      "data: not-valid-json",
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      "",
    ].join("\n");
    const events = parseAll(sse);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "text", content: "ok" });
  });

  it("parses usage data", () => {
    const sse = 'data: {"usage":{"prompt_tokens":100,"completion_tokens":50}}\n\n';
    const events = parseAll(sse);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "usage", promptTokens: 100, completionTokens: 50 });
  });

  it("reads cached and cache-write tokens from prompt_tokens_details", () => {
    const sse = 'data: {"usage":{"prompt_tokens":100,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":80,"cache_write_tokens":4}}}\n\n';
    const events = parseAll(sse);
    expect(events[0]).toEqual({ type: "usage", promptTokens: 100, completionTokens: 50, cachedTokens: 80, cacheWriteTokens: 4 });
  });

  it("parses a tool call delta", () => {
    const sse = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_1","function":{"name":"read_file","arguments":""}}]}}]}\n\n';
    const events = parseAll(sse);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "tool_call",
      index: 0,
      id: "tc_1",
      functionName: "read_file",
      argumentsFragment: "",
    });
  });

  it("parses incremental tool call argument fragments", () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"/foo\\"}"}}]}}]}',
      "",
    ].join("\n");
    const events = parseAll(sse);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "tool_call", index: 0, argumentsFragment: '{"path"' });
    expect(events[1]).toMatchObject({ type: "tool_call", index: 0, argumentsFragment: ':"/foo"}' });
  });

  it("handles buffer split across chunks correctly", () => {
    // Simulate a chunk that's split mid-line between two read() calls
    const decoder = new TextDecoder();
    const line = 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n';
    const midpoint = Math.floor(line.length / 2);
    const chunk1 = sseBytes(line.slice(0, midpoint));
    const chunk2 = sseBytes(line.slice(midpoint));

    const { events: e1, newBuf: buf1 } = parseOpenAiSseChunk(chunk1, "", decoder);
    expect(e1).toHaveLength(0); // incomplete line — nothing yet

    const { events: e2 } = parseOpenAiSseChunk(chunk2, buf1, decoder);
    expect(e2).toHaveLength(1);
    expect(e2[0]).toEqual({ type: "text", content: "Hi" });
  });

  it("handles empty chunk", () => {
    const decoder = new TextDecoder();
    const { events, newBuf } = parseOpenAiSseChunk(new Uint8Array(0), "", decoder);
    expect(events).toHaveLength(0);
    expect(newBuf).toBe("");
  });

  it("real-world sequence: text + done", () => {
    const sseText = [
      'data: {"choices":[{"delta":{"content":"The"}}]}',
      'data: {"choices":[{"delta":{"content":" answer"}}]}',
      'data: {"choices":[{"delta":{"content":" is 42"}}]}',
      'data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}',
      "data: [DONE]",
      "",
    ].join("\n");
    const events = parseAll(sseText);
    const full = events.flatMap((e) => (e.type === "text" ? [e.content] : [])).join("");
    expect(full).toBe("The answer is 42");
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      promptTokens: 12,
      completionTokens: 3,
    });
  });
});

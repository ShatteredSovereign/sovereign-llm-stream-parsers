/** Tests for `parseAnthropicSseLine` and `parseAnthropicSseChunk`. */
import { describe, expect, it } from "vitest";
import {
  parseAnthropicSseChunk,
  parseAnthropicSseLine,
  type AnthropicSseEvent,
} from "../src/index.js";

describe("parseAnthropicSseLine", () => {
  it("parses a content_block_delta with text_delta", () => {
    const line = 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}';
    const evt = parseAnthropicSseLine(line) as AnthropicSseEvent & { type: "content_block_delta"; delta: { text: string } };
    expect(evt).toMatchObject({ type: "content_block_delta", index: 0 });
    expect(evt.delta).toMatchObject({ type: "text_delta", text: "Hello" });
  });

  it("parses a content_block_start for tool_use", () => {
    const line = 'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tc_1","name":"read_file"}}';
    const evt = parseAnthropicSseLine(line) as AnthropicSseEvent & { type: "content_block_start"; content_block: { type: string; id: string; name: string } };
    expect(evt).toMatchObject({ type: "content_block_start", index: 0 });
    expect(evt.content_block).toMatchObject({ type: "tool_use", id: "tc_1", name: "read_file" });
  });

  it("parses message_start with usage", () => {
    const line = 'data: {"type":"message_start","message":{"usage":{"input_tokens":100}}}';
    const evt = parseAnthropicSseLine(line);
    expect(evt).toMatchObject({ type: "message_start" });
  });

  it("returns null for event: lines (not data:)", () => {
    expect(parseAnthropicSseLine("event: content_block_delta")).toBeNull();
    expect(parseAnthropicSseLine("")).toBeNull();
    expect(parseAnthropicSseLine(": keep-alive")).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    expect(parseAnthropicSseLine("data: not-valid-json")).toBeNull();
  });
});

describe("parseAnthropicSseChunk", () => {
  it("parses multiple events from one chunk", () => {
    const decoder = new TextDecoder();
    const enc = new TextEncoder();
    const sseText = [
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" there"}}',
      "event: content_block_stop",
      'data: {"type":"content_block_stop","index":0}',
      "",
    ].join("\n");
    const { events } = parseAnthropicSseChunk(enc.encode(sseText), "", decoder);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ type: "content_block_delta" });
    expect(events[1]).toMatchObject({ type: "content_block_delta" });
    expect(events[2]).toMatchObject({ type: "content_block_stop" });
  });

  it("handles buffer split correctly", () => {
    const line = 'data: {"type":"message_stop"}\n\n';
    const enc = new TextEncoder();
    const mid = Math.floor(line.length / 2);
    const decoder = new TextDecoder();
    const { events: e1, newBuf: buf1 } = parseAnthropicSseChunk(enc.encode(line.slice(0, mid)), "", decoder);
    expect(e1).toHaveLength(0);
    const { events: e2 } = parseAnthropicSseChunk(enc.encode(line.slice(mid)), buf1, decoder);
    expect(e2).toHaveLength(1);
    expect(e2[0]).toMatchObject({ type: "message_stop" });
  });
});

/** Edge cases: split bytes, CRLF, malformed input, interleaved tool calls. */
import { describe, expect, it } from "vitest";
import {
  accumulateToolCallDelta,
  parseAnthropicSseChunk,
  parseAnthropicSseLine,
  parseOpenAiSseChunk,
  type AccumulatedToolCall,
  type AnthropicSseEvent,
  type SseEvent,
} from "../src/index.js";

const enc = new TextEncoder();

/** Feed byte chunks through the OpenAI parser the way a stream reader would. */
function runOpenAi(chunks: Uint8Array[]): SseEvent[] {
  const decoder = new TextDecoder();
  let buf = "";
  const all: SseEvent[] = [];
  for (const chunk of chunks) {
    const { events, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
    buf = newBuf;
    all.push(...events);
  }
  return all;
}

describe("multi-byte characters split across chunks", () => {
  it("decodes a 4-byte emoji split between two chunks (OpenAI)", () => {
    const bytes = enc.encode('data: {"choices":[{"delta":{"content":"ok 😀 done"}}]}\n\n');
    const emojiStart = bytes.indexOf(0xf0);
    const events = runOpenAi([bytes.slice(0, emojiStart + 2), bytes.slice(emojiStart + 2)]);
    expect(events).toEqual([{ type: "text", content: "ok 😀 done" }]);
  });

  it("decodes a 3-byte character split one byte at a time (Anthropic)", () => {
    const bytes = enc.encode(
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"€uro"}}\n\n',
    );
    const decoder = new TextDecoder();
    let buf = "";
    const all: AnthropicSseEvent[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const { events, newBuf } = parseAnthropicSseChunk(bytes.slice(i, i + 1), buf, decoder);
      buf = newBuf;
      all.push(...events);
    }
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ delta: { type: "text_delta", text: "€uro" } });
  });
});

describe("line endings and framing", () => {
  it("accepts CRLF line endings", () => {
    const events = runOpenAi([
      enc.encode('data: {"choices":[{"delta":{"content":"a"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'),
    ]);
    expect(events).toEqual([{ type: "text", content: "a" }, { type: "done" }]);
  });

  it("accepts `data:` with no space after the colon", () => {
    const events = runOpenAi([enc.encode('data:{"choices":[{"delta":{"content":"a"}}]}\n')]);
    expect(events).toEqual([{ type: "text", content: "a" }]);
  });

  it("holds an unterminated final line in the buffer until it is flushed", () => {
    const decoder = new TextDecoder();
    const { events, newBuf } = parseOpenAiSseChunk(enc.encode("data: [DONE]"), "", decoder);
    expect(events).toEqual([]);
    expect(newBuf).toBe("data: [DONE]");
  });

  it("emits [DONE] once its newline arrives in a later chunk", () => {
    expect(runOpenAi([enc.encode("data: [DO"), enc.encode("NE]\n")])).toEqual([{ type: "done" }]);
  });
});

describe("malformed input", () => {
  it("skips JSON that is not an object (null, number, array, string)", () => {
    const sse = ["data: null", "data: 5", "data: [1,2]", 'data: "x"', 'data: {"choices":[{"delta":{"content":"ok"}}]}', ""].join("\n");
    expect(runOpenAi([enc.encode(sse)])).toEqual([{ type: "text", content: "ok" }]);
  });

  it("tolerates missing or wrongly typed fields", () => {
    const sse = [
      'data: {"choices":[]}',
      'data: {"choices":"nope"}',
      'data: {"choices":[{}]}',
      'data: {"choices":[{"delta":{"content":""}}]}',
      'data: {"usage":null}',
      "",
    ].join("\n");
    expect(runOpenAi([enc.encode(sse)])).toEqual([]);
  });

  it("clamps negative and fractional cached-token counts and ignores non-numeric ones", () => {
    const sse = [
      'data: {"usage":{"prompt_tokens":1,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":-5,"cache_write_tokens":"x"}}}',
      'data: {"usage":{"prompt_tokens":1,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":2.9}}}',
      "",
    ].join("\n");
    expect(runOpenAi([enc.encode(sse)])).toEqual([
      { type: "usage", promptTokens: 1, completionTokens: 2, cachedTokens: 0 },
      { type: "usage", promptTokens: 1, completionTokens: 2, cachedTokens: 2 },
    ]);
  });

  it("returns null for Anthropic data lines without a string type", () => {
    expect(parseAnthropicSseLine("data: null")).toBeNull();
    expect(parseAnthropicSseLine("data: {}")).toBeNull();
    expect(parseAnthropicSseLine('data: {"type":1}')).toBeNull();
    expect(parseAnthropicSseLine("data: [DONE]")).toBeNull();
    expect(parseAnthropicSseLine("data:")).toBeNull();
  });

  it("keeps parsing after a malformed Anthropic line", () => {
    const sse = ["data: {oops", 'data: {"type":"message_stop"}', ""].join("\n");
    const { events } = parseAnthropicSseChunk(enc.encode(sse), "", new TextDecoder());
    expect(events).toEqual([{ type: "message_stop" }]);
  });
});

describe("interleaved tool calls", () => {
  it("rebuilds two parallel calls whose fragments alternate", () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"get_weather","arguments":""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"get_time","arguments":""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{\\"tz\\":\\"UTC\\"}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Paris\\"}"}}]}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    const acc = new Map<number, AccumulatedToolCall>();
    for (const evt of runOpenAi([enc.encode(sse)])) {
      if (evt.type === "tool_call") accumulateToolCallDelta(acc, evt);
    }
    expect([...acc.values()]).toEqual([
      { id: "call_a", name: "get_weather", arguments: '{"city":"Paris"}' },
      { id: "call_b", name: "get_time", arguments: '{"tz":"UTC"}' },
    ]);
    expect(JSON.parse(acc.get(0)!.arguments)).toEqual({ city: "Paris" });
  });

  it("defaults a missing tool_call index to 0", () => {
    const events = runOpenAi([
      enc.encode('data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{}"}}]}}]}\n'),
    ]);
    expect(events[0]).toMatchObject({ type: "tool_call", index: 0 });
  });

  it("uses a placeholder id until a real id arrives, and keeps the name once set", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, { type: "tool_call", index: 2, argumentsFragment: "{" });
    expect(acc.get(2)).toEqual({ id: "tc_2", name: "", arguments: "{" });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 2, id: "call_z", functionName: "f" });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 2, argumentsFragment: "}" });
    expect(acc.get(2)).toEqual({ id: "call_z", name: "f", arguments: "{}" });
  });
});

describe("Anthropic tool_use stream", () => {
  it("exposes block start, partial_json deltas and stop for caller-side assembly", () => {
    const sse = [
      "event: content_block_start",
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_weather"}}',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":"}}',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"Paris\\"}"}}',
      'data: {"type":"content_block_stop","index":1}',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}',
      'data: {"type":"message_stop"}',
      "",
    ].join("\n");
    const { events } = parseAnthropicSseChunk(enc.encode(sse), "", new TextDecoder());
    let json = "";
    for (const e of events) {
      if (e.type === "content_block_delta" && e.delta.type === "input_json_delta") json += e.delta.partial_json;
    }
    expect(JSON.parse(json)).toEqual({ city: "Paris" });
    expect(events.at(-2)).toMatchObject({ type: "message_delta", delta: { stop_reason: "tool_use" } });
  });
});

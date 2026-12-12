/** `accumulateAnthropicToolUse`: rebuild tool_use inputs from content block events. */
import { describe, expect, it } from "vitest";
import {
  accumulateAnthropicToolUse,
  type AccumulatedAnthropicToolUse,
  type AnthropicSseEvent,
} from "../src/index.js";
import { ANTHROPIC_SERVER_TOOL, ANTHROPIC_TEXT, ANTHROPIC_THINKING_TOOL } from "./fixtures/providers.js";
import { bytes, fixedChunks, randomChunks, runAnthropic } from "./helpers/streams.js";

type Blocks = Map<number, AccumulatedAnthropicToolUse>;

/** Fold a whole event list into a fresh map. */
function accumulate(events: readonly AnthropicSseEvent[]): Blocks {
  const blocks: Blocks = new Map();
  for (const event of events) accumulateAnthropicToolUse(blocks, event);
  return blocks;
}

/** An event the parser would pass through, built from loose JSON. */
function event(json: object): AnthropicSseEvent {
  return json as AnthropicSseEvent;
}

describe("accumulateAnthropicToolUse", () => {
  it("rebuilds a tool_use input from its fragments, and marks it complete at content_block_stop", () => {
    const blocks = accumulate(ANTHROPIC_THINKING_TOOL.expected);
    expect([...blocks]).toEqual([
      [1, { id: "toolu_01", name: "get_weather", arguments: '{"location": "Lake Charles, LA"}', complete: true, serverTool: false }],
    ]);
    expect(JSON.parse(blocks.get(1)!.arguments)).toEqual({ location: "Lake Charles, LA" });
  });

  it("tracks server tool blocks too, and marks them", () => {
    const blocks = accumulate(ANTHROPIC_SERVER_TOOL.expected);
    expect([...blocks.values()]).toEqual([
      { id: "srvtoolu_01", name: "web_search", arguments: '{"query":"lake charles"}', complete: true, serverTool: true },
    ]);
  });

  it("ignores a stream with no tool use", () => {
    expect(accumulate(ANTHROPIC_TEXT.expected).size).toBe(0);
  });

  it("gives the same result however the bytes were chunked", () => {
    const whole = [...accumulate(ANTHROPIC_THINKING_TOOL.expected)];
    const data = bytes(ANTHROPIC_THINKING_TOOL.text);
    for (const chunks of [fixedChunks(data, 1), fixedChunks(data, 13), randomChunks(data, 9, 50)]) {
      expect([...accumulate(runAnthropic(chunks).events)]).toEqual(whole);
    }
  });

  it("keeps parallel tool_use blocks apart, whatever order their fragments interleave", () => {
    const blocks = accumulate([
      event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t0", name: "a" } }),
      event({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "b" } }),
      event({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"y":' } }),
      event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"x":1}' } }),
      event({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "2}" } }),
      event({ type: "content_block_stop", index: 0 }),
    ]);
    expect(blocks.get(0)).toEqual({ id: "t0", name: "a", arguments: '{"x":1}', complete: true, serverTool: false });
    expect(blocks.get(1)).toEqual({ id: "t1", name: "b", arguments: '{"y":2}', complete: false, serverTool: false });
  });

  it("returns the updated entry for a tool event and undefined for everything else", () => {
    const blocks: Blocks = new Map();
    const start = event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "f" } });
    expect(accumulateAnthropicToolUse(blocks, start)).toBe(blocks.get(0));
    const delta = event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } });
    expect(accumulateAnthropicToolUse(blocks, delta)).toBe(blocks.get(0));
    expect(accumulateAnthropicToolUse(blocks, event({ type: "ping" }))).toBeUndefined();
    expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } }))).toBeUndefined();
    expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_stop", index: 0 }))).toBe(blocks.get(0));
  });

  it("ignores fragments and stops for a block it never saw start", () => {
    const blocks: Blocks = new Map();
    expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: "{}" } }))).toBeUndefined();
    expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_stop", index: 3 }))).toBeUndefined();
    expect(blocks.size).toBe(0);
  });

  it("does not trust the shape: bad indexes, ids, names and fragments are ignored or emptied", () => {
    const blocks: Blocks = new Map();
    for (const index of ["0", null, -1, 1.5, Infinity]) {
      accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index, content_block: { type: "tool_use", id: "t", name: "f" } }));
    }
    expect(blocks.size).toBe(0);
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: 7, name: {} } }));
    for (const index of ["0", null, -1, 1.5]) {
      const delta = { type: "input_json_delta", partial_json: "bad" };
      expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index, delta }))).toBeUndefined();
      expect(accumulateAnthropicToolUse(blocks, event({ type: "content_block_stop", index }))).toBeUndefined();
    }
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 5 } }));
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index: 1, content_block: null }));
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 0, delta: null }));
    expect([...blocks]).toEqual([[0, { id: "", name: "", arguments: "", complete: false, serverTool: false }]]);
  });

  it("starts the block over if the same index starts again, so a reused map cannot leak a previous message", () => {
    const blocks: Blocks = new Map();
    const start = (id: string): AnthropicSseEvent =>
      event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "f" } });
    accumulateAnthropicToolUse(blocks, start("old"));
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{old" } }));
    accumulateAnthropicToolUse(blocks, start("new"));
    expect(blocks.get(0)).toEqual({ id: "new", name: "f", arguments: "", complete: false, serverTool: false });
  });

  it("stops tracking an index when a different kind of block starts there", () => {
    const blocks: Blocks = new Map();
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "f" } }));
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
    expect(blocks.size).toBe(0);
  });

  it("handles 5,000 fragments of one input without slowing down", () => {
    const blocks: Blocks = new Map();
    accumulateAnthropicToolUse(blocks, event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "f" } }));
    const started = performance.now();
    for (let i = 0; i < 5000; i++) {
      accumulateAnthropicToolUse(blocks, event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "x".repeat(200) } }));
    }
    expect(blocks.get(0)!.arguments).toHaveLength(1_000_000);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

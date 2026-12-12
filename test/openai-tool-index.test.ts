/** Tool calls whose deltas carry no `index`, as Gemini's OpenAI-compatible endpoint sends them. */
import { describe, expect, it } from "vitest";
import {
  accumulateToolCallDelta,
  type AccumulatedToolCall,
  type SseEvent,
  type SseToolCallDelta,
} from "../src/index.js";
import { GEMINI_PARALLEL_TOOLS, GEMINI_TOOL } from "./fixtures/providers.js";
import { bytes, fixedChunks, runOpenAi } from "./helpers/streams.js";

/** Fold every tool call event of a stream into one map. */
function accumulate(events: SseEvent[]): Map<number, AccumulatedToolCall> {
  const acc = new Map<number, AccumulatedToolCall>();
  for (const event of events) if (event.type === "tool_call") accumulateToolCallDelta(acc, event);
  return acc;
}

/** A delta that came without an `index`. */
function unindexed(fields: Partial<SseToolCallDelta>): SseToolCallDelta {
  return { type: "tool_call", index: 0, indexMissing: true, ...fields };
}

describe("the parser marks a tool call delta that had no index", () => {
  it("sets indexMissing for a missing index and for a non-numeric one, and still reports index 0", () => {
    const line = (index: string): string =>
      `data: {"choices":[{"delta":{"tool_calls":[{${index}"function":{"arguments":"{}"}}]}}]}\n`;
    for (const index of ["", '"index":"1",', '"index":null,']) {
      const [event] = runOpenAi([bytes(line(index))]).events;
      expect(event).toMatchObject({ type: "tool_call", index: 0, indexMissing: true });
    }
  });

  it("leaves indexMissing out when the index is a number", () => {
    const line = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}\n';
    const [event] = runOpenAi([bytes(line)]).events;
    expect(event).not.toHaveProperty("indexMissing");
  });
});

describe("accumulating deltas without an index", () => {
  it("keeps two whole calls apart when each arrives with its own id (Gemini parallel calls)", () => {
    const calls = accumulate(runOpenAi([bytes(GEMINI_PARALLEL_TOOLS.text)]).events);
    expect([...calls.values()]).toEqual([
      { id: "function-call-111", name: "get_weather", arguments: '{"location":"Chicago, IL"}' },
      { id: "function-call-222", name: "get_time", arguments: '{"tz":"UTC"}' },
    ]);
  });

  it("rebuilds a single Gemini call intact", () => {
    const calls = accumulate(runOpenAi([bytes(GEMINI_TOOL.text)]).events);
    expect([...calls.values()]).toEqual([
      { id: "function-call-6343865352258303385", name: "get_weather", arguments: '{"location":"Chicago, IL"}' },
    ]);
  });

  it("gives the same calls however the Gemini stream is chunked", () => {
    const whole = [...accumulate(runOpenAi([bytes(GEMINI_PARALLEL_TOOLS.text)]).events).values()];
    for (const size of [1, 3, 17, 64]) {
      const chunked = accumulate(runOpenAi(fixedChunks(bytes(GEMINI_PARALLEL_TOOLS.text), size)).events);
      expect([...chunked.values()]).toEqual(whole);
    }
  });

  it("appends an unindexed fragment that has no id or name to the latest call", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, unindexed({ id: "call_a", functionName: "f", argumentsFragment: '{"a":' }));
    accumulateToolCallDelta(acc, unindexed({ argumentsFragment: "1}" }));
    accumulateToolCallDelta(acc, unindexed({ id: "call_b", functionName: "g", argumentsFragment: "{}" }));
    accumulateToolCallDelta(acc, unindexed({ argumentsFragment: " " }));
    expect([...acc.values()]).toEqual([
      { id: "call_a", name: "f", arguments: '{"a":1}' },
      { id: "call_b", name: "g", arguments: "{} " },
    ]);
  });

  it("treats a repeated id as the same call, even when it is not the latest one", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, unindexed({ id: "call_a", functionName: "f", argumentsFragment: "{" }));
    accumulateToolCallDelta(acc, unindexed({ id: "call_b", functionName: "g", argumentsFragment: "[" }));
    accumulateToolCallDelta(acc, unindexed({ id: "call_a", argumentsFragment: "}" }));
    expect([...acc.values()]).toEqual([
      { id: "call_a", name: "f", arguments: "{}" },
      { id: "call_b", name: "g", arguments: "[" },
    ]);
  });

  it("starts a new call when a second name arrives and neither delta has an id", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, unindexed({ functionName: "f", argumentsFragment: "{}" }));
    accumulateToolCallDelta(acc, unindexed({ functionName: "g", argumentsFragment: "{}" }));
    expect([...acc.keys()]).toEqual([0, 1]);
    expect([...acc.values()].map((c) => c.name)).toEqual(["f", "g"]);
  });

  it("fills in the name of a call that began with only arguments", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, unindexed({ argumentsFragment: "{" }));
    accumulateToolCallDelta(acc, unindexed({ functionName: "f", argumentsFragment: "}" }));
    expect([...acc.values()]).toEqual([{ id: "tc_0", name: "f", arguments: "{}" }]);
  });

  it("puts a new unindexed call after the highest index already in use", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, { type: "tool_call", index: 4, id: "call_x", functionName: "f" });
    const entry = accumulateToolCallDelta(acc, unindexed({ id: "call_y", functionName: "g" }));
    expect([...acc.keys()]).toEqual([4, 5]);
    expect(entry.id).toBe("call_y");
  });

  it("does not change how indexed deltas accumulate, even when indexMissing is false", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, id: "call_a", functionName: "f" });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 1, id: "call_b", functionName: "g" });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, argumentsFragment: "{}" });
    expect(acc.get(0)).toEqual({ id: "call_a", name: "f", arguments: "{}" });
    expect(acc.get(1)).toEqual({ id: "call_b", name: "g", arguments: "" });
  });
});

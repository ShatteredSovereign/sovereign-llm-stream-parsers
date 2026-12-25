/** Tests for `accumulateToolCallDelta`. */
import { describe, expect, it } from "vitest";
import { accumulateToolCallDelta, type AccumulatedToolCall } from "../src/index.js";

describe("accumulateToolCallDelta", () => {
  it("builds a complete tool call from fragments", () => {
    const acc = new Map<number, AccumulatedToolCall>();

    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, id: "tc_abc", functionName: "read_file", argumentsFragment: undefined });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, argumentsFragment: '{"p' });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, argumentsFragment: 'ath":"/foo"}' });

    const result = acc.get(0)!;
    expect(result.id).toBe("tc_abc");
    expect(result.name).toBe("read_file");
    expect(result.arguments).toBe('{"path":"/foo"}');
  });

  it("handles multiple parallel tool calls at different indexes", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, { type: "tool_call", index: 0, id: "tc_0", functionName: "tool_a", argumentsFragment: "{}" });
    accumulateToolCallDelta(acc, { type: "tool_call", index: 1, id: "tc_1", functionName: "tool_b", argumentsFragment: "{}" });

    expect(acc.get(0)!.name).toBe("tool_a");
    expect(acc.get(1)!.name).toBe("tool_b");
  });

  it("does not collide unindexed deltas after a Number.MAX_SAFE_INTEGER index", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    accumulateToolCallDelta(acc, {
      type: "tool_call",
      index: 0,
      id: "call_zero",
      functionName: "zero",
      argumentsFragment: '{"z":0}',
    });
    accumulateToolCallDelta(acc, {
      type: "tool_call",
      index: Number.MAX_SAFE_INTEGER - 1,
      id: "call_near_max",
      functionName: "near_max",
      argumentsFragment: '{"n":1}',
    });
    accumulateToolCallDelta(acc, {
      type: "tool_call",
      index: Number.MAX_SAFE_INTEGER,
      id: "call_max",
      functionName: "extreme",
      argumentsFragment: '{"x":1}',
    });
    accumulateToolCallDelta(acc, {
      type: "tool_call",
      index: 0,
      indexMissing: true,
      id: "call_a",
      functionName: "alpha",
      argumentsFragment: '{"a":1}',
    });
    accumulateToolCallDelta(acc, {
      type: "tool_call",
      index: 0,
      indexMissing: true,
      id: "call_b",
      functionName: "beta",
      argumentsFragment: '{"b":2}',
    });

    expect(acc.size).toBe(5);
    const ids = [...acc.values()].map((c) => c.id);
    expect(ids).toEqual(["call_zero", "call_near_max", "call_max", "call_a", "call_b"]);
    expect([...acc.values()].map((c) => c.arguments)).toEqual(['{"z":0}', '{"n":1}', '{"x":1}', '{"a":1}', '{"b":2}']);
  });
});

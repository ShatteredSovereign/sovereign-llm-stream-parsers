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
});

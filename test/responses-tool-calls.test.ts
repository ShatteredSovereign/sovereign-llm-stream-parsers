/** Tests for Responses API function-call accumulation. */
import { describe, expect, it } from "vitest";
import {
  accumulateResponsesFunctionCall,
  finalizeResponsesFunctionCalls,
  type AccumulatedResponsesFunctionCall,
  type ResponsesSseEvent,
} from "../src/index.js";

describe("accumulateResponsesFunctionCall & finalizeResponsesFunctionCalls", () => {
  it("rebuilds parallel function calls and orders them by outputIndex", () => {
    const acc = new Map<string, AccumulatedResponsesFunctionCall>();
    const events: ResponsesSseEvent[] = [
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { type: "function_call", id: "fc_2", call_id: "call_2", name: "get_time", arguments: "" },
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather", arguments: "" },
      },
      { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '{"city":' },
      { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 1, delta: '{"tz":"CST"}' },
      { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '"Lake Charles"}' },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc_1",
        output_index: 0,
        name: "get_weather",
        arguments: '{"city":"Lake Charles"}',
      },
      {
        type: "response.output_item.done",
        output_index: 1,
        item: { type: "function_call", id: "fc_2", call_id: "call_2", name: "get_time", arguments: '{"tz":"CST"}' },
      },
      // Non-function items & other events ignored:
      { type: "response.output_item.added", output_index: 2, item: { type: "message", id: "msg_1" } },
      { type: "response.output_text.delta", delta: "hi" },
    ];

    for (const e of events) accumulateResponsesFunctionCall(acc, e);

    expect(finalizeResponsesFunctionCalls(acc)).toEqual([
      {
        id: "fc_1",
        callId: "call_1",
        name: "get_weather",
        arguments: '{"city":"Lake Charles"}',
        outputIndex: 0,
        complete: true,
      },
      {
        id: "fc_2",
        callId: "call_2",
        name: "get_time",
        arguments: '{"tz":"CST"}',
        outputIndex: 1,
        complete: true,
      },
    ]);
  });

  it("handles out-of-order deltas, missing item_id promotion, and entries without outputIndex", () => {
    const acc = new Map<string, AccumulatedResponsesFunctionCall>();

    // 1. Delta arrives with output_index only (no item_id yet)
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      output_index: 0,
      delta: '{"a":1}',
    });
    // Later output_item.done arrives with item.id -> promotes key to fc_promoted
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.done",
      output_index: 0,
      item: { type: "function_call", id: "fc_promoted", call_id: "call_p", name: "fn_p", arguments: '{"a":1}' },
    });

    // 2. Delta arrives with item_id only (no output_index yet), then output_item.done adds output_index
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      item_id: "fc_late_idx",
      delta: '{"b":2}',
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.done",
      output_index: 1,
      item: { type: "function_call", id: "fc_late_idx", call_id: "call_b", name: "fn_b" },
    });
    // Another delta with only output_index: 1 matches existing fc_late_idx via scan
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.done",
      output_index: 1,
      arguments: "",
    });

    // 3. Entry with neither item_id nor output_index -> sorted last
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.done",
      arguments: "{}",
    });

    // 4. output_item.added carrying pre-populated arguments and no item.id
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      output_index: 2,
      item: { type: "function_call", call_id: "call_pre", name: "pre", arguments: '{"x":true}' },
    });
    // Second delta using fallback output_index:2 without item_id
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.done",
      output_index: 2,
      arguments: '{"x":true}',
    });

    const ordered = finalizeResponsesFunctionCalls(acc);
    expect(ordered.map((c) => c.outputIndex)).toEqual([0, 1, 2, undefined]);
    expect(ordered[0]).toMatchObject({ id: "fc_promoted", callId: "call_p", name: "fn_p", complete: true });
    expect(ordered[1]).toMatchObject({ id: "fc_late_idx", arguments: '{"b":2}', outputIndex: 1, complete: true });
    expect(ordered[2]).toMatchObject({ callId: "call_pre", name: "pre", arguments: '{"x":true}', complete: true });
    expect(ordered[3]).toMatchObject({ id: "", arguments: "{}", complete: true });
  });

  it("is immune to prototype-pollution item_id values", () => {
    const acc = new Map<string, AccumulatedResponsesFunctionCall>();
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      item_id: "__proto__",
      delta: '{"safe":true}',
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.done",
      item_id: "constructor",
      name: "ctor",
      arguments: "{}",
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      item: { type: "function_call" },
    });
    expect(finalizeResponsesFunctionCalls(acc)).toHaveLength(3);
    expect(({} as Record<string, unknown>)["safe"]).toBeUndefined();
  });

  it("keeps distinct item_ids at the same output_index separate instead of merging arguments", () => {
    const acc = new Map<string, AccumulatedResponsesFunctionCall>();
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      output_index: 0,
      item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "first" },
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      item_id: "fc_1",
      output_index: 0,
      delta: '{"a":1}',
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      item_id: "fc_2",
      output_index: 0,
      delta: '{"b":2}',
    });

    expect(acc.size).toBe(2);
    expect(acc.get("fc_1")?.arguments).toBe('{"a":1}');
    expect(acc.get("fc_2")?.arguments).toBe('{"b":2}');
  });

  it("does not overwrite literal fn_N or output_index:N item_ids with synthetic fallback keys", () => {
    const acc = new Map<string, AccumulatedResponsesFunctionCall>();
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      item: { type: "function_call", id: "fn_2", call_id: "call_literal", name: "literal_fn" },
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      item: { type: "function_call", id: "fn_2#1", call_id: "call_literal_2", name: "literal_fn_2" },
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      delta: '{"unidentified":true}',
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.output_item.added",
      item: { type: "function_call", id: "output_index:0", call_id: "call_oi", name: "literal_oi" },
    });
    accumulateResponsesFunctionCall(acc, {
      type: "response.function_call_arguments.delta",
      output_index: 0,
      delta: '{"fallback":true}',
    });

    expect(acc.size).toBe(5);
    expect(acc.get("fn_2")?.name).toBe("literal_fn");
    expect(acc.get("fn_2")?.arguments).toBe("");
    expect(acc.get("fn_2#1")?.name).toBe("literal_fn_2");
    expect(acc.get("output_index:0")?.name).toBe("literal_oi");
    expect(acc.get("output_index:0")?.arguments).toBe("");
  });
});

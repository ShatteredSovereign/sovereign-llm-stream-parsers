/** The Anthropic event union: what a consumer's `switch` sees, and what the parser really yields. */
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  parseAnthropicSseLine,
  type AnthropicContentBlock,
  type AnthropicSseEvent,
} from "../src/index.js";

/** A consumer's handler written the way the README recommends: known events handled, the rest ignored. */
function describeEvent(event: AnthropicSseEvent): string {
  switch (event.type) {
    case "message_start":
    case "content_block_stop":
    case "message_stop":
    case "ping":
    case "error":
      return event.type;
    case "content_block_start":
      return `start:${event.content_block.type}`;
    case "content_block_delta":
      return `delta:${event.delta.type}`;
    case "message_delta":
      return `stop:${event.delta?.stop_reason ?? "none"}`;
    default:
      // A type the union does not list can still arrive; ignoring it is the safe answer.
      return "ignored";
  }
}

describe("AnthropicSseEvent", () => {
  it("includes ping, which the API sends in ordinary streams", () => {
    expectTypeOf<{ type: "ping" }>().toExtend<AnthropicSseEvent>();
    const event = parseAnthropicSseLine('data: {"type": "ping"}');
    expect(event).toEqual({ type: "ping" });
    expect(describeEvent(event!)).toBe("ping");
  });

  it("types the blocks and deltas the API documents beyond text and tool_use", () => {
    const blocks: AnthropicContentBlock[] = [
      { type: "text", text: "" },
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "redacted_thinking", data: "opaque" },
      { type: "tool_use", id: "toolu_1", name: "f", input: {} },
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search" },
      { type: "web_search_tool_result", content: [] },
      { type: "some_future_block" },
    ];
    expect(blocks).toHaveLength(7);
    expectTypeOf<{ type: "citations_delta"; citation: Record<string, unknown> }>().toExtend<
      Extract<AnthropicSseEvent, { type: "content_block_delta" }>["delta"]
    >();
  });

  it("types stop_reason as a string or null, as message_delta sends it", () => {
    const event = parseAnthropicSseLine('data: {"type":"message_delta","delta":{"stop_reason":null,"stop_sequence":null}}');
    expect(event).toMatchObject({ type: "message_delta", delta: { stop_reason: null } });
    expect(describeEvent(event!)).toBe("stop:none");
  });

  it("passes an event type the union does not list through unchanged, so a default branch is required", () => {
    const event = parseAnthropicSseLine('data: {"type":"future_event","x":1}');
    expect(event).toEqual({ type: "future_event", x: 1 });
    expect(describeEvent(event!)).toBe("ignored");
  });
});

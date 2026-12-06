/** Tests for the `finish` event, taken from `choices[0].finish_reason`. */
import { describe, expect, it } from "vitest";
import { flushOpenAiSse, parseOpenAiSseChunk, type SkippedLine, type SseEvent } from "../src/index.js";

const enc = new TextEncoder();

/** Parse `data:` payloads (one per line) and report what was skipped. */
function parse(...payloads: string[]): { events: SseEvent[]; skipped: SkippedLine[] } {
  const skipped: SkippedLine[] = [];
  const decoder = new TextDecoder();
  const options = { onSkippedLine: (s: SkippedLine): void => void skipped.push(s) };
  const sse = payloads.map((p) => `data: ${p}`).join("\n") + "\n";
  const { events, newBuf } = parseOpenAiSseChunk(enc.encode(sse), "", decoder, options);
  return { events: [...events, ...flushOpenAiSse(newBuf, decoder, options)], skipped };
}

describe("finish events", () => {
  it.each(["stop", "length", "tool_calls", "content_filter", "function_call", "error", "eos"])(
    "reports finish_reason %s on an empty delta",
    (reason) => {
      expect(parse(`{"choices":[{"index":0,"delta":{},"finish_reason":"${reason}"}]}`).events).toEqual([
        { type: "finish", reason },
      ]);
    },
  );

  it("reports a finish_reason on a choice that has no delta at all", () => {
    expect(parse('{"choices":[{"finish_reason":"stop"}]}').events).toEqual([{ type: "finish", reason: "stop" }]);
  });

  it.each(["null", '""', "5", "true", "[]", '{"a":1}'])("does not report finish_reason %s", (value) => {
    const { events, skipped } = parse(`{"choices":[{"delta":{"content":"a"},"finish_reason":${value}}]}`);
    expect(events).toEqual([{ type: "text", content: "a" }]);
    expect(skipped).toEqual([]);
  });

  it("puts finish after the text and tool calls of the same chunk, before usage", () => {
    const { events } = parse(
      '{"choices":[{"delta":{"content":"end","tool_calls":[{"index":0,"id":"c"}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}',
    );
    expect(events.map((e) => e.type)).toEqual(["text", "tool_call", "finish", "usage"]);
  });

  it("reads only choices[0]", () => {
    const { events } = parse(
      '{"choices":[{"delta":{"content":"a"}},{"delta":{},"finish_reason":"stop"}]}',
      '{"choices":[{"delta":{}, "finish_reason":"length"},{"delta":{},"finish_reason":"stop"}]}',
    );
    expect(events).toEqual([{ type: "text", content: "a" }, { type: "finish", reason: "length" }]);
  });

  it("tells a content-filter stop from a clean one, and an error stop with its error", () => {
    const { events } = parse(
      '{"error":{"message":"upstream failed"},"choices":[{"delta":{},"finish_reason":"error"}]}',
      '{"choices":[{"delta":{},"finish_reason":"content_filter"}]}',
      "[DONE]",
    );
    expect(events).toEqual([
      { type: "finish", reason: "error" },
      { type: "error", message: "upstream failed" },
      { type: "finish", reason: "content_filter" },
      { type: "done" },
    ]);
  });

  it("is found at every chunk boundary and in a final line with no newline", () => {
    const bytes = enc.encode('data: {"choices":[{"delta":{"content":"x"},"finish_reason":"stop"}]}');
    for (let at = 0; at <= bytes.length; at++) {
      const decoder = new TextDecoder();
      const first = parseOpenAiSseChunk(bytes.subarray(0, at), "", decoder);
      const second = parseOpenAiSseChunk(bytes.subarray(at), first.newBuf, decoder);
      const events = [...first.events, ...second.events, ...flushOpenAiSse(second.newBuf, decoder)];
      expect(events, `split at ${String(at)}`).toEqual([{ type: "text", content: "x" }, { type: "finish", reason: "stop" }]);
    }
  });

  it("passes an unusual reason through as plain data", () => {
    const reason = "<b>\u202Estop</b> __proto__";
    expect(parse(JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })).events).toEqual([
      { type: "finish", reason },
    ]);
  });
});

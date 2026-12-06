/** Tests for mid-stream OpenAI-compatible `{"error": ...}` payloads. */
import { describe, expect, it } from "vitest";
import {
  flushOpenAiSse,
  parseOpenAiSseChunk,
  type SkippedLine,
  type SseEvent,
} from "../src/index.js";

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

describe("error events", () => {
  it("turns the documented error object into an event", () => {
    const { events, skipped } = parse(
      '{"error":{"message":"The server had an error","type":"server_error","param":null,"code":null}}',
    );
    expect(events).toEqual([{ type: "error", message: "The server had an error", errorType: "server_error" }]);
    expect(skipped).toEqual([]);
  });

  it("keeps a string or numeric code, and drops other codes", () => {
    const code = (value: string): unknown => (parse(`{"error":{"code":${value}}}`).events[0] as { code?: unknown }).code;
    expect(code('"rate_limit_exceeded"')).toBe("rate_limit_exceeded");
    expect(code("429")).toBe(429);
    expect(code("1e309")).toBeUndefined();
    expect(code("null")).toBeUndefined();
    expect(code('{"a":1}')).toBeUndefined();
  });

  it("accepts an error that is just a string", () => {
    expect(parse('{"error":"upstream timeout"}').events).toEqual([{ type: "error", message: "upstream timeout" }]);
  });

  it("emits an event for an empty error object, with no fields", () => {
    expect(parse('{"error":{}}').events).toEqual([{ type: "error" }]);
  });

  it("ignores wrongly typed message and type fields", () => {
    expect(parse('{"error":{"message":5,"type":["x"]}}').events).toEqual([{ type: "error" }]);
  });

  it.each(["null", "false", "true", '""', "0", "7", "[]", '["boom"]'])("does not treat `error: %s` as an error", (value) => {
    const { events, skipped } = parse(`{"error":${value},"choices":[{"delta":{"content":"hi"}}]}`);
    expect(events).toEqual([{ type: "text", content: "hi" }]);
    expect(skipped).toEqual([]);
  });

  it("puts the error after the content and usage of the same chunk", () => {
    const { events } = parse(
      '{"error":{"message":"cut off"},"choices":[{"delta":{"content":"par"}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}',
    );
    expect(events.map((e) => e.type)).toEqual(["text", "usage", "error"]);
  });

  it("keeps parsing after an error line", () => {
    const { events } = parse(
      '{"choices":[{"delta":{"content":"a"}}]}',
      '{"error":{"message":"oops"}}',
      '{"choices":[{"delta":{"content":"b"}}]}',
      "[DONE]",
    );
    expect(events.map((e) => e.type)).toEqual(["text", "error", "text", "done"]);
  });

  it("is found in a final line with no newline, and at every chunk boundary", () => {
    const bytes = enc.encode('data: {"error":{"message":"late","type":"server_error"}}');
    for (let at = 0; at <= bytes.length; at++) {
      const decoder = new TextDecoder();
      const first = parseOpenAiSseChunk(bytes.subarray(0, at), "", decoder);
      const second = parseOpenAiSseChunk(bytes.subarray(at), first.newBuf, decoder);
      const events = [...first.events, ...second.events, ...flushOpenAiSse(second.newBuf, decoder)];
      expect(events, `split at ${String(at)}`).toEqual([{ type: "error", message: "late", errorType: "server_error" }]);
    }
  });

  it("passes a hostile message through as plain data, without touching it", () => {
    const message = "<script>alert(1)</script>\u202E\u0000 ${process.exit()} __proto__";
    const { events } = parse(JSON.stringify({ error: { message } }));
    expect(events).toEqual([{ type: "error", message }]);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

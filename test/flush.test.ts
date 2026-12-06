/** Tests for the end-of-stream flush functions. */
import { describe, expect, it } from "vitest";
import {
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  type AnthropicSseEvent,
  type SseEvent,
} from "../src/index.js";

const enc = new TextEncoder();

/** Run the full OpenAI lifecycle: parse every chunk, then flush. */
function openAiLifecycle(chunks: Uint8Array[]): SseEvent[] {
  const decoder = new TextDecoder();
  let buf = "";
  const events: SseEvent[] = [];
  for (const chunk of chunks) {
    const result = parseOpenAiSseChunk(chunk, buf, decoder);
    buf = result.newBuf;
    events.push(...result.events);
  }
  events.push(...flushOpenAiSse(buf, decoder));
  return events;
}

describe("flushOpenAiSse", () => {
  it("emits a final data line that has no trailing newline", () => {
    const events = openAiLifecycle([enc.encode('data: {"choices":[{"delta":{"content":"tail"}}]}')]);
    expect(events).toEqual([{ type: "text", content: "tail" }]);
  });

  it("emits a final [DONE] that has no trailing newline", () => {
    expect(openAiLifecycle([enc.encode("data: [DONE]")])).toEqual([{ type: "done" }]);
  });

  it("returns nothing when the stream ended cleanly", () => {
    const events = openAiLifecycle([enc.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n')]);
    expect(events).toEqual([{ type: "text", content: "a" }]);
  });

  it("returns nothing for an empty buffer", () => {
    expect(flushOpenAiSse("", new TextDecoder())).toEqual([]);
  });

  it("does not duplicate events already emitted", () => {
    const decoder = new TextDecoder();
    const first = parseOpenAiSseChunk(enc.encode('data: {"choices":[{"delta":{"content":"a"}}]}\ndata: [DONE]'), "", decoder);
    expect(first.events).toEqual([{ type: "text", content: "a" }]);
    expect(flushOpenAiSse(first.newBuf, decoder)).toEqual([{ type: "done" }]);
  });

  it("flushes bytes the decoder is still holding at the end of the stream", () => {
    // A multi-byte character cut off mid-sequence decodes to U+FFFD on flush.
    const bytes = enc.encode('data: {"choices":[{"delta":{"content":"€"}}]}');
    const cut = bytes.length - 3; // lands inside the 3-byte euro sign
    const decoder = new TextDecoder();
    const { events, newBuf } = parseOpenAiSseChunk(bytes.slice(0, cut), "", decoder);
    expect(events).toEqual([]);
    expect(flushOpenAiSse(newBuf, decoder)).toEqual([]); // truncated JSON is skipped, not thrown
  });

  it("reports a truncated final line through onSkippedLine", () => {
    const skipped: string[] = [];
    flushOpenAiSse('data: {"choices":[{"delta":{"con', new TextDecoder(), {
      onSkippedLine: ({ line, reason }) => skipped.push(`${reason}:${line}`),
    });
    expect(skipped).toEqual(['invalid-json:data: {"choices":[{"delta":{"con']);
  });
});

describe("flushAnthropicSse", () => {
  it("emits a final event that has no trailing newline", () => {
    const decoder = new TextDecoder();
    const { events, newBuf } = parseAnthropicSseChunk(enc.encode('data: {"type":"message_stop"}'), "", decoder);
    expect(events).toEqual([]);
    const tail: AnthropicSseEvent[] = flushAnthropicSse(newBuf, decoder);
    expect(tail).toEqual([{ type: "message_stop" }]);
  });

  it("returns nothing for an empty buffer", () => {
    expect(flushAnthropicSse("", new TextDecoder())).toEqual([]);
  });
});

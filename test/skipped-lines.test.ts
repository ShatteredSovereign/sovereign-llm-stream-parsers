/** Tests for the `onSkippedLine` hook: skipped input must be observable. */
import { describe, expect, it } from "vitest";
import {
  parseAnthropicSseChunk,
  parseAnthropicSseLine,
  parseOpenAiSseChunk,
  type SkippedLine,
} from "../src/index.js";

const enc = new TextEncoder();

describe("onSkippedLine (OpenAI)", () => {
  it("reports invalid JSON and non-object JSON, and keeps parsing", () => {
    const skipped: SkippedLine[] = [];
    const sse = [
      "data: {oops",
      "data: null",
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      "",
    ].join("\n");
    const { events } = parseOpenAiSseChunk(enc.encode(sse), "", new TextDecoder(), {
      onSkippedLine: (s) => skipped.push(s),
    });
    expect(events).toEqual([{ type: "text", content: "ok" }]);
    expect(skipped).toEqual([
      { line: "data: {oops", reason: "invalid-json" },
      { line: "data: null", reason: "not-an-object" },
    ]);
  });

  it("does not report comments, event lines, blank lines or [DONE]", () => {
    const skipped: SkippedLine[] = [];
    const sse = [": keep-alive", "event: message", "", "data: [DONE]", ""].join("\n");
    parseOpenAiSseChunk(enc.encode(sse), "", new TextDecoder(), { onSkippedLine: (s) => skipped.push(s) });
    expect(skipped).toEqual([]);
  });

  it("propagates an exception thrown by the callback", () => {
    expect(() =>
      parseOpenAiSseChunk(enc.encode("data: {oops\n"), "", new TextDecoder(), {
        onSkippedLine: () => {
          throw new Error("hook failed");
        },
      }),
    ).toThrow("hook failed");
  });
});

describe("onSkippedLine (Anthropic)", () => {
  it("reports the three skip reasons", () => {
    const skipped: SkippedLine[] = [];
    const options = {
      onSkippedLine: (s: SkippedLine): void => {
        skipped.push(s);
      },
    };
    expect(parseAnthropicSseLine("data: {oops", options)).toBeNull();
    expect(parseAnthropicSseLine("data: [1]", options)).toBeNull();
    expect(parseAnthropicSseLine('data: {"index":0}', options)).toBeNull();
    expect(skipped.map((s) => s.reason)).toEqual(["invalid-json", "not-an-object", "missing-type"]);
  });

  it("reports skips found while parsing a chunk", () => {
    const skipped: SkippedLine[] = [];
    const sse = ["data: nope", 'data: {"type":"message_stop"}', ""].join("\n");
    const { events } = parseAnthropicSseChunk(enc.encode(sse), "", new TextDecoder(), {
      onSkippedLine: (s) => skipped.push(s),
    });
    expect(events).toEqual([{ type: "message_stop" }]);
    expect(skipped).toHaveLength(1);
  });
});

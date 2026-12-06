/** Numbers from the stream are untrusted: token counts and tool call indexes. */
import { describe, expect, it } from "vitest";
import {
  accumulateToolCallDelta,
  parseOpenAiSseChunk,
  type AccumulatedToolCall,
  type SkippedLine,
  type SseEvent,
  type SseToolCallDelta,
  type SseUsage,
} from "../src/index.js";

const enc = new TextEncoder();

/** Parse `data:` payloads (one per line), collecting skipped lines. */
function parse(...payloads: string[]): { events: SseEvent[]; skipped: SkippedLine[] } {
  const skipped: SkippedLine[] = [];
  const sse = payloads.map((p) => `data: ${p}`).join("\n") + "\n";
  const { events } = parseOpenAiSseChunk(enc.encode(sse), "", new TextDecoder(), {
    onSkippedLine: (s) => skipped.push(s),
  });
  return { events, skipped };
}

/** The usage event of a stream whose usage object is `usage`. */
function usageOf(usage: string): SseUsage {
  const [event] = parse(`{"usage":${usage}}`).events;
  if (event?.type !== "usage") throw new Error("expected a usage event");
  return event;
}

/** The tool call events of one delta whose `tool_calls` is `entries`. */
function toolCalls(entries: string): { calls: SseToolCallDelta[]; skipped: SkippedLine[] } {
  const { events, skipped } = parse(`{"choices":[{"delta":{"tool_calls":${entries}}}]}`);
  const calls = events.flatMap((e) => (e.type === "tool_call" ? [e] : []));
  return { calls, skipped };
}

describe("token counts", () => {
  it("clamps negatives to 0 and rounds fractions down, for prompt and completion tokens", () => {
    expect(usageOf('{"prompt_tokens":-7,"completion_tokens":-0.4}')).toEqual({
      type: "usage",
      promptTokens: 0,
      completionTokens: 0,
    });
    expect(usageOf('{"prompt_tokens":1.9,"completion_tokens":2.5}')).toMatchObject({
      promptTokens: 1,
      completionTokens: 2,
    });
  });

  it("reads infinite values (1e309) as 0, not Infinity", () => {
    expect(usageOf('{"prompt_tokens":1e309,"completion_tokens":-1e309}')).toMatchObject({
      promptTokens: 0,
      completionTokens: 0,
    });
  });

  it("caps huge finite values at the largest safe integer", () => {
    const usage = usageOf('{"prompt_tokens":1e300,"completion_tokens":9007199254740993}');
    expect(usage.promptTokens).toBe(Number.MAX_SAFE_INTEGER);
    expect(usage.completionTokens).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("turns -0 into 0", () => {
    const usage = usageOf('{"prompt_tokens":-0,"completion_tokens":0}');
    expect(Object.is(usage.promptTokens, 0)).toBe(true);
  });

  it("applies the same rules to cached tokens as before", () => {
    expect(usageOf('{"prompt_tokens_details":{"cached_tokens":-5,"cache_write_tokens":3.7}}')).toMatchObject({
      cachedTokens: 0,
      cacheWriteTokens: 3,
    });
  });
});

describe("tool call indexes", () => {
  it.each(["-1", "1.5", "1e309", "-1e309", "9007199254740992", "-0.0001"])(
    "skips an entry whose index is %s, and reports it once",
    (index) => {
      const entry = `{"index":${index},"id":"x","function":{"name":"f","arguments":"{}"}}`;
      const { calls, skipped } = toolCalls(`[${entry}]`);
      expect(calls).toEqual([]);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]?.reason).toBe("invalid-tool-call-index");
      expect(skipped[0]?.line).toContain(`"index":${index}`);
    },
  );

  it("keeps the valid entries of the same delta and reports each bad one", () => {
    const { calls, skipped } = toolCalls(
      '[{"index":0,"id":"a"},{"index":-1,"id":"b"},{"index":2,"id":"c"},{"index":1e309,"id":"d"}]',
    );
    expect(calls.map((c) => c.id)).toEqual(["a", "c"]);
    expect(skipped.map((s) => s.reason)).toEqual(["invalid-tool-call-index", "invalid-tool-call-index"]);
  });

  it("accepts the largest safe integer, and turns -0 into 0", () => {
    expect(toolCalls('[{"index":9007199254740991}]').calls[0]?.index).toBe(Number.MAX_SAFE_INTEGER);
    expect(Object.is(toolCalls('[{"index":-0}]').calls[0]?.index, 0)).toBe(true);
  });

  it("still reads a missing or non-numeric index as 0, without a report", () => {
    const { calls, skipped } = toolCalls('[{"id":"a"},{"index":"1","id":"b"},{"index":null,"id":"c"}]');
    expect(calls.map((c) => c.index)).toEqual([0, 0, 0]);
    expect(skipped).toEqual([]);
  });

  it("works without an onSkippedLine hook", () => {
    const line = 'data: {"choices":[{"delta":{"tool_calls":[{"index":-1}]}}]}\n';
    expect(parseOpenAiSseChunk(enc.encode(line), "", new TextDecoder()).events).toEqual([]);
  });

  it("never lets a hostile index become a key of the caller's accumulator", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    const { calls } = toolCalls(
      '[{"index":1e309,"id":"x"},{"index":-3,"id":"y"},{"index":0.5,"id":"z"},{"index":1,"id":"ok","function":{"name":"f","arguments":"{}"}}]',
    );
    for (const call of calls) accumulateToolCallDelta(acc, call);
    expect([...acc.keys()]).toEqual([1]);
  });
});

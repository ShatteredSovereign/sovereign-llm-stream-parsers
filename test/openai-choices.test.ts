/** Streams requested with `n > 1`: only choice 0 is read, and the rest are reported. */
import { describe, expect, it } from "vitest";
import { bytes, fixedChunks, runOpenAi } from "./helpers/streams.js";

/** A chunk line carrying the given choices. */
function line(choices: object[]): string {
  return `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices })}\n\n`;
}

describe("choices other than choice 0", () => {
  it("does not mix a second choice into the first (one choice per chunk, as OpenAI streams n > 1)", () => {
    const stream =
      line([{ index: 0, delta: { content: "A1" } }]) +
      line([{ index: 1, delta: { content: "B1" } }]) +
      line([{ index: 0, delta: { content: "A2" } }]) +
      line([{ index: 1, delta: {}, finish_reason: "stop" }]) +
      line([{ index: 0, delta: {}, finish_reason: "stop" }]);
    const result = runOpenAi([bytes(stream)]);
    expect(result.events).toEqual([
      { type: "text", content: "A1" },
      { type: "text", content: "A2" },
      { type: "finish", reason: "stop" },
    ]);
    expect(result.skipped.map((s) => s.reason)).toEqual(["non-primary-choice", "non-primary-choice"]);
  });

  it("reads choice 0 when a chunk carries several choices, whatever their order", () => {
    const result = runOpenAi([
      bytes(line([{ index: 1, delta: { content: "B" } }, { index: 0, delta: { content: "A" } }])),
    ]);
    expect(result.events).toEqual([{ type: "text", content: "A" }]);
    expect(result.skipped.map((s) => s.reason)).toEqual(["non-primary-choice"]);
  });

  it("reports the line once, however many choices were dropped", () => {
    const choices = [0, 1, 2, 3].map((index) => ({ index, delta: { content: String(index) } }));
    expect(runOpenAi([bytes(line(choices))]).skipped).toHaveLength(1);
  });

  it("still reads usage from a chunk whose only choice is not choice 0", () => {
    const text = `data: ${JSON.stringify({ choices: [{ index: 1, delta: {} }], usage: { prompt_tokens: 3, completion_tokens: 4 } })}\n`;
    expect(runOpenAi([bytes(text)]).events).toEqual([{ type: "usage", promptTokens: 3, completionTokens: 4 }]);
  });

  it("treats a choice with no index, or a non-numeric one, as choice 0", () => {
    const text = line([{ delta: { content: "x" } }]) + line([{ index: "0", delta: { content: "y" } }]);
    const result = runOpenAi([bytes(text)]);
    expect(result.events).toEqual([
      { type: "text", content: "x" },
      { type: "text", content: "y" },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it("reports nothing for the ordinary single-choice stream and for an empty choices list", () => {
    const text = line([{ index: 0, delta: { content: "a" } }]) + line([]) + line([null as unknown as object]);
    const result = runOpenAi([bytes(text)]);
    expect(result.events).toEqual([{ type: "text", content: "a" }]);
    expect(result.skipped).toEqual([]);
  });

  it("reports the same lines however the stream is chunked", () => {
    const stream = line([{ index: 1, delta: { content: "B" } }]) + line([{ index: 0, delta: { content: "A" } }]);
    const whole = runOpenAi([bytes(stream)]);
    for (const size of [1, 5, 23]) expect(runOpenAi(fixedChunks(bytes(stream), size))).toEqual(whole);
  });
});

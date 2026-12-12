/** Large and long-running streams: huge lines, many events, many tiny chunks. */
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_LINE_LENGTH } from "../src/framing.js";
import { parseOpenAiSseChunk } from "../src/index.js";
import { bytes, fixedChunks, randomChunks, runAnthropic, runOpenAi } from "./helpers/streams.js";

/** An OpenAI text chunk line. */
function openAiLine(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
}

/** An Anthropic text delta frame. */
function anthropicLine(text: string): string {
  const payload = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } };
  return `event: content_block_delta\ndata: ${JSON.stringify(payload)}\n\n`;
}

describe("huge lines", () => {
  it("delivers a 6 MiB Anthropic delta (a base64-sized payload under the default cap) intact", () => {
    const big = "A".repeat(6 * 1024 * 1024);
    const result = runAnthropic(fixedChunks(bytes(anthropicLine(big)), 64 * 1024));
    expect(result.skipped).toEqual([]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ delta: { text: big } });
  });

  it("drops a line over the default cap, reports it once, and keeps parsing after it", () => {
    const over = openAiLine("B".repeat(DEFAULT_MAX_LINE_LENGTH + 1024));
    const stream = openAiLine("before") + over + openAiLine("after");
    const result = runOpenAi(fixedChunks(bytes(stream), 256 * 1024));
    expect(result.events).toEqual([
      { type: "text", content: "before" },
      { type: "text", content: "after" },
    ]);
    expect(result.skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
    expect(result.skipped[0]?.line.length).toBeLessThanOrEqual(200);
  });

  it("never parses a forged event hidden in the tail of a dropped line", () => {
    const forged = '{"type":"message_stop"}';
    const hidden = `data: ${"x".repeat(2000)} data: ${forged}\n`;
    const stream = hidden + anthropicLine("ok");
    const result = runAnthropic(fixedChunks(bytes(stream), 97), { maxLineLength: 1000 });
    expect(result.events.map((e) => e.type)).toEqual(["content_block_delta"]);
    expect(result.skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it("gives the same events for a capped stream however it is chunked", () => {
    const stream = openAiLine("a") + openAiLine("C".repeat(5000)) + openAiLine("b");
    const expected = runOpenAi([bytes(stream)], { maxLineLength: 1000 });
    for (let seed = 1; seed <= 25; seed++) {
      const result = runOpenAi(randomChunks(bytes(stream), seed, 300), { maxLineLength: 1000 });
      expect(result).toEqual(expected);
    }
  });
});

describe("stress", () => {
  const COUNT = 20_000;
  const lines = Array.from({ length: COUNT }, (_, i) => openAiLine(`token ${String(i)} é😀`));
  const stream = bytes(lines.join("") + "data: [DONE]\n\n");

  it("parses 20,000 events cut into 1 to 512 byte chunks, equal to a single-chunk parse", () => {
    const started = performance.now();
    const chunked = runOpenAi(randomChunks(stream, 42, 512));
    const elapsed = performance.now() - started;
    expect(chunked.events).toHaveLength(COUNT + 1);
    expect(chunked).toEqual(runOpenAi([stream]));
    // Generous: it takes well under a second. This only catches a quadratic regression.
    expect(elapsed).toBeLessThan(10_000);
  });

  it("parses one 4 MiB line arriving in 16-byte chunks in linear time", () => {
    const line = bytes(openAiLine("D".repeat(4 * 1024 * 1024)));
    const started = performance.now();
    const result = runOpenAi(fixedChunks(line, 16));
    const elapsed = performance.now() - started;
    expect(result.events).toHaveLength(1);
    expect(elapsed).toBeLessThan(10_000);
  });

  it("keeps the leftover buffer bounded while a newline-free stream never ends", () => {
    const decoder = new TextDecoder();
    const piece = bytes("x".repeat(64 * 1024));
    const options = { maxLineLength: 100_000 };
    let buf = "";
    let peak = 0;
    for (let i = 0; i < 200; i++) {
      const result = parseOpenAiSseChunk(piece, buf, decoder, options);
      expect(result.events).toEqual([]);
      buf = result.newBuf;
      peak = Math.max(peak, buf.length);
    }
    expect(peak).toBeLessThanOrEqual(options.maxLineLength + 1);
  });
});

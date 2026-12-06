/** Chunk boundaries must never change what is parsed, nor make parsing slow. */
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

/** A small deterministic PRNG (mulberry32) so failures reproduce. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cut `bytes` into pieces of 1 to `maxSize` bytes. */
function randomChunks(bytes: Uint8Array, maxSize: number, random: () => number): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; ) {
    const size = 1 + Math.floor(random() * maxSize);
    pieces.push(bytes.subarray(at, at + size));
    at += size;
  }
  return pieces;
}

/** Cut `bytes` into fixed-size pieces. */
function fixedChunks(bytes: Uint8Array, size: number): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) pieces.push(bytes.subarray(at, at + size));
  return pieces;
}

/** Run chunks through the OpenAI parser the way the README read loop does. */
function openAi(chunks: Uint8Array[]): SseEvent[] {
  const decoder = new TextDecoder();
  let buf = "";
  const events: SseEvent[] = [];
  for (const chunk of chunks) {
    const result = parseOpenAiSseChunk(chunk, buf, decoder);
    buf = result.newBuf;
    events.push(...result.events);
  }
  return [...events, ...flushOpenAiSse(buf, decoder)];
}

/** Run chunks through the Anthropic parser the way the README read loop does. */
function anthropic(chunks: Uint8Array[]): AnthropicSseEvent[] {
  const decoder = new TextDecoder();
  let buf = "";
  const events: AnthropicSseEvent[] = [];
  for (const chunk of chunks) {
    const result = parseAnthropicSseChunk(chunk, buf, decoder);
    buf = result.newBuf;
    events.push(...result.events);
  }
  return [...events, ...flushAnthropicSse(buf, decoder)];
}

const OPENAI_STREAM = [
  'data: {"choices":[{"delta":{"content":"Héllo 👋🏽 wörld"}}]}',
  ": keep-alive",
  "",
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{\\"a\\":"}}]}}]}',
  "data: not json",
  'data: {"usage":{"prompt_tokens":3,"completion_tokens":4}}',
  "data: [DONE]",
].join("\r\n");

const ANTHROPIC_STREAM = [
  "event: content_block_delta",
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"€uro ☀️"}}',
  "",
  'data: {"type":"ping"}',
  'data: {"type":"message_stop"}',
].join("\n");

describe("chunk boundaries do not change the result", () => {
  it("gives the same OpenAI events for 200 random chunkings (CRLF, multi-byte, no final newline)", () => {
    const bytes = enc.encode(OPENAI_STREAM);
    const expected = openAi([bytes]);
    expect(expected.map((event) => event.type)).toEqual(["text", "tool_call", "usage", "done"]);
    const random = seededRandom(1);
    for (let run = 0; run < 200; run++) {
      expect(openAi(randomChunks(bytes, 1 + (run % 12), random))).toEqual(expected);
    }
  });

  it("gives the same Anthropic events for 200 random chunkings", () => {
    const bytes = enc.encode(ANTHROPIC_STREAM);
    const expected = anthropic([bytes]);
    expect(expected).toHaveLength(3);
    const random = seededRandom(2);
    for (let run = 0; run < 200; run++) {
      expect(anthropic(randomChunks(bytes, 1 + (run % 12), random))).toEqual(expected);
    }
  });

  it("handles a chunk that is only a newline, and CR and LF in separate chunks", () => {
    const parts = ['data: {"choices":[{"delta":{"content":"a"}}]}', "\r", "\n", "\n", "data: [DONE]\r", "\n"];
    expect(openAi(parts.map((part) => enc.encode(part)))).toEqual([{ type: "text", content: "a" }, { type: "done" }]);
  });
});

describe("one long line delivered in small chunks", () => {
  // Quadratic behaviour here took 33 s for 2 MiB in 64-byte chunks (one chunk: 38 ms). The budget
  // is deliberately loose, for slow CI machines, but far below the quadratic cost.
  const BUDGET_MS = 3000;
  const TWO_MIB = 2 * 1024 * 1024;

  it("parses a 2 MiB OpenAI text delta in 64-byte chunks within the time budget", () => {
    const text = "y".repeat(TWO_MIB);
    const bytes = enc.encode(`data: {"choices":[{"delta":{"content":"${text}"}}]}\n`);
    const started = performance.now();
    const events = openAi(fixedChunks(bytes, 64));
    const elapsed = performance.now() - started;
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "text", content: text });
    expect(elapsed).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it("parses a 2 MiB Anthropic text delta in 64-byte chunks within the time budget", () => {
    const text = "y".repeat(TWO_MIB);
    const bytes = enc.encode(
      `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n`,
    );
    const started = performance.now();
    const events = anthropic(fixedChunks(bytes, 64));
    const elapsed = performance.now() - started;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "content_block_delta", delta: { text } });
    expect(elapsed).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it("parses a 256 KiB line fed one byte at a time", () => {
    const text = "z".repeat(256 * 1024);
    const bytes = enc.encode(`data: {"choices":[{"delta":{"content":"${text}"}}]}\n`);
    const started = performance.now();
    const events = openAi(fixedChunks(bytes, 1));
    const elapsed = performance.now() - started;
    expect(events).toEqual([{ type: "text", content: text }]);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  }, 60_000);
});

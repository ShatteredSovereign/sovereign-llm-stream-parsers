/** Fail-closed hostile SSE input: truncated frames, controls, depth, bounds, bad API args. */
import { describe, expect, it } from "vitest";
import {
  flushAnthropicSse,
  flushGeminiSse,
  flushOpenAiSse,
  flushResponsesSse,
  iterateStream,
  openAiSseParser,
  parseAnthropicSseChunk,
  parseAnthropicSseLine,
  parseGeminiSseChunk,
  parseOpenAiSseChunk,
  parsePartialJson,
  parseResponsesSseChunk,
  parseResponsesSseLine,
  type ParseOptions,
  type SkippedLine,
  type StreamDecoder,
} from "../src/index.js";

const enc = new TextEncoder();

type ParseFn = (
  chunk: Uint8Array,
  buf: string,
  decoder: StreamDecoder,
  options?: ParseOptions,
) => { events: unknown[]; newBuf: string };
type FlushFn = (buf: string, decoder: StreamDecoder, options?: ParseOptions) => unknown[];

const PARSERS: { name: string; parse: ParseFn; flush: FlushFn; ok: string }[] = [
  {
    name: "openai",
    parse: parseOpenAiSseChunk,
    flush: flushOpenAiSse,
    ok: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n',
  },
  {
    name: "anthropic",
    parse: parseAnthropicSseChunk,
    flush: flushAnthropicSse,
    ok: 'data: {"type":"ping"}\n',
  },
  {
    name: "gemini",
    parse: parseGeminiSseChunk,
    flush: flushGeminiSse,
    ok: 'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n',
  },
  {
    name: "responses",
    parse: parseResponsesSseChunk,
    flush: flushResponsesSse,
    ok: 'data: {"type":"response.output_text.delta","delta":"ok"}\n',
  },
];

function run(parse: ParseFn, flush: FlushFn, chunks: Uint8Array[], options: ParseOptions = {}): {
  events: unknown[];
  skipped: SkippedLine[];
  maxBuf: number;
} {
  const skipped: SkippedLine[] = [];
  const decoder = new TextDecoder();
  let buf = "";
  let maxBuf = 0;
  const events: unknown[] = [];
  const hooked: ParseOptions = { ...options, onSkippedLine: (s) => skipped.push(s) };
  for (const chunk of chunks) {
    const result = parse(chunk, buf, decoder, hooked);
    buf = result.newBuf;
    maxBuf = Math.max(maxBuf, buf.length);
    events.push(...result.events);
  }
  events.push(...flush(buf, decoder, hooked));
  return { events, skipped, maxBuf };
}

function nest(depth: number): string {
  return '{"a":' + "[".repeat(depth) + "1" + "]".repeat(depth) + "}";
}

describe("hostile streams fail closed", () => {
  it.each(PARSERS)("$name skips truncated JSON, non-objects, NUL, DEL, and deep nesting", ({ parse, flush, ok }) => {
    const wire = [
      "data: {\"choices\":",
      "data: null",
      "data: [1]",
      'data: {"a":"\0"}',
      "data: {\"a\":\"\x7f\"}",
      "data: " + nest(80),
      ok.trimEnd(),
      "",
    ].join("\n");
    const { events, skipped } = run(parse, flush, [enc.encode(wire)]);
    expect(events.length).toBeGreaterThan(0);
    expect(skipped.map((s) => s.reason)).toEqual([
      "invalid-json",
      "not-an-object",
      "not-an-object",
      "invalid-control",
      "invalid-control",
      "too-deep",
    ]);
  });

  it.each(PARSERS)("$name keeps leftover bounded when a hostile stream never sends a newline", ({ parse, flush }) => {
    const junk = enc.encode("x".repeat(50_000));
    const { events, skipped, maxBuf } = run(parse, flush, [junk.subarray(0, 20_000), junk.subarray(20_000)], {
      maxLineLength: 1000,
    });
    expect(events).toEqual([]);
    expect(maxBuf).toBeLessThanOrEqual(1001);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it.each(PARSERS)("$name survives mixed CR/LF, missing trailing newline, and split UTF-8", ({ parse, flush, ok }) => {
    const text = ok.replace(/\n/g, "\r\n") + ok.trimEnd();
    const bytes = enc.encode(text.replace("ok", "東京"));
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
    const { events } = run(parse, flush, chunks);
    expect(events.length).toBeGreaterThan(0);
  });

  it.each(PARSERS)("$name does not throw on random hostile bytes and never grows buf without bound", ({ parse, flush }) => {
    let seed = 0x9e3779b9;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let n = 0; n < 40; n++) {
      const len = 32 + (rand() % 200);
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = rand() & 0xff;
      const { maxBuf } = run(parse, flush, [bytes], { maxLineLength: 64 });
      expect(maxBuf).toBeLessThanOrEqual(65);
    }
  });

  it("does not pollute Object.prototype from __proto__ payloads", () => {
    const proto = 'data: {"type":"ping","__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}}}\n';
    parseAnthropicSseChunk(enc.encode(proto), "", new TextDecoder());
    parseResponsesSseChunk(
      enc.encode('data: {"type":"unknown.event","__proto__":{"polluted":true}}\n'),
      "",
      new TextDecoder(),
    );
    parseGeminiSseChunk(
      enc.encode('data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"f","args":{"__proto__":{"polluted":true}}}}]}}]}\n'),
      "",
      new TextDecoder(),
    );
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("rejects non-string, null and non-Uint8Array public inputs with TypeError", () => {
    const decoder = new TextDecoder();
    expect(() => parseOpenAiSseChunk(null as unknown as Uint8Array, "", decoder)).toThrow(TypeError);
    expect(() => parseOpenAiSseChunk(enc.encode("x"), null as unknown as string, decoder)).toThrow(TypeError);
    expect(() => parseOpenAiSseChunk(enc.encode("x"), "", null as unknown as StreamDecoder)).toThrow(TypeError);
    expect(() => parseOpenAiSseChunk("data: {}\n" as unknown as Uint8Array, "", decoder)).toThrow(TypeError);
    expect(() => flushOpenAiSse(null as unknown as string, decoder)).toThrow(TypeError);
    expect(() => flushAnthropicSse("", { decode: 1 } as unknown as StreamDecoder)).toThrow(TypeError);
    expect(() => flushGeminiSse("", 1 as unknown as StreamDecoder)).toThrow(TypeError);
    expect(() => flushResponsesSse("", decoder)).not.toThrow();
    expect(() => parseAnthropicSseLine(null as unknown as string)).toThrow(TypeError);
    expect(() => parseResponsesSseLine(1 as unknown as string)).toThrow(TypeError);
    expect(parsePartialJson(null as unknown as string)).toEqual({ ok: false });
    expect(parsePartialJson("")).toEqual({ ok: false });
  });

  it("iterateStream rejects a non-iterable source", async () => {
    await expect(async () => {
      for await (const event of iterateStream(null as unknown as Uint8Array[], openAiSseParser)) {
        expect(event).toBeUndefined();
      }
    }).rejects.toThrow(TypeError);
  });
});

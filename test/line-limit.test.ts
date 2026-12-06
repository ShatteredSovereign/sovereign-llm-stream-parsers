/** Tests for `ParseOptions.maxLineLength`: bounded memory, one report, no forged lines. */
import { describe, expect, it } from "vitest";
import {
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  type ParseOptions,
  type SkippedLine,
  type SseEvent,
} from "../src/index.js";

const enc = new TextEncoder();

/** One OpenAI text line carrying `content`. */
function textLine(content: string): string {
  return `data: {"choices":[{"delta":{"content":"${content}"}}]}`;
}

/** Result of running a whole stream: events, skipped lines and the largest leftover seen. */
interface Run {
  events: SseEvent[];
  skipped: SkippedLine[];
  maxBuf: number;
}

/** Run chunks through the OpenAI parser the way the README read loop does. */
function runOpenAi(chunks: Uint8Array[], options: ParseOptions = {}): Run {
  const skipped: SkippedLine[] = [];
  const withHook: ParseOptions = { ...options, onSkippedLine: (s) => skipped.push(s) };
  const decoder = new TextDecoder();
  let buf = "";
  let maxBuf = 0;
  const events: SseEvent[] = [];
  for (const chunk of chunks) {
    const result = parseOpenAiSseChunk(chunk, buf, decoder, withHook);
    buf = result.newBuf;
    maxBuf = Math.max(maxBuf, buf.length);
    events.push(...result.events);
  }
  events.push(...flushOpenAiSse(buf, decoder, withHook));
  return { events, skipped, maxBuf };
}

/** Cut `bytes` into pieces at the given offsets. */
function cutAt(bytes: Uint8Array, ...offsets: number[]): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  let start = 0;
  for (const offset of offsets) {
    pieces.push(bytes.subarray(start, offset));
    start = offset;
  }
  pieces.push(bytes.subarray(start));
  return pieces;
}

/** Cut `bytes` into fixed-size pieces. */
function fixed(bytes: Uint8Array, size: number): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) pieces.push(bytes.subarray(at, at + size));
  return pieces;
}

const texts = (events: SseEvent[]): string[] => events.flatMap((e) => (e.type === "text" ? [e.content] : []));

describe("the limit itself", () => {
  const line = textLine("abcd");

  it("accepts a line of exactly maxLineLength and rejects one character more", () => {
    const at = runOpenAi([enc.encode(`${line}\n`)], { maxLineLength: line.length });
    expect(texts(at.events)).toEqual(["abcd"]);
    expect(at.skipped).toEqual([]);

    const over = runOpenAi([enc.encode(`${line}\n`)], { maxLineLength: line.length - 1 });
    expect(over.events).toEqual([]);
    expect(over.skipped).toEqual([{ line, reason: "line-too-long" }]);
  });

  it("applies the same rule to a final line that has no newline (flush)", () => {
    const over = runOpenAi([enc.encode(line)], { maxLineLength: line.length - 1 });
    expect(over.events).toEqual([]);
    expect(over.skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
    expect(texts(runOpenAi([enc.encode(line)], { maxLineLength: line.length }).events)).toEqual(["abcd"]);
  });

  it("quotes at most 200 characters of the dropped line, trimmed", () => {
    const { skipped } = runOpenAi([enc.encode(`  ${"x".repeat(500)}\n`)], { maxLineLength: 100 });
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.line).toBe("x".repeat(198));
  });

  it("keeps parsing the lines before and after a dropped line", () => {
    const stream = `${textLine("one")}\n${"data: ".padEnd(300, "z")}\n${textLine("two")}\n`;
    const { events, skipped } = runOpenAi([enc.encode(stream)], { maxLineLength: 100 });
    expect(texts(events)).toEqual(["one", "two"]);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it("does not need an onSkippedLine hook", () => {
    const decoder = new TextDecoder();
    const result = parseOpenAiSseChunk(enc.encode(`${"q".repeat(50)}\n${textLine("ok")}\n`), "", decoder, {
      maxLineLength: 20,
    });
    expect(result.events).toEqual([]);
    expect(result.newBuf).toBe("");
  });

  it("limits Anthropic lines too, and reports them", () => {
    const skipped: SkippedLine[] = [];
    const options: ParseOptions = { maxLineLength: 60, onSkippedLine: (s) => skipped.push(s) };
    const stream = `data: ${"p".repeat(200)}\ndata: {"type":"message_stop"}\n`;
    const decoder = new TextDecoder();
    const { events, newBuf } = parseAnthropicSseChunk(enc.encode(stream), "", decoder, options);
    expect(events).toEqual([{ type: "message_stop" }]);
    expect(flushAnthropicSse(newBuf, decoder, options)).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it("rejects a limit that is below 1 or not a number", () => {
    for (const bad of [0, -5, Number.NaN]) {
      expect(() => parseOpenAiSseChunk(enc.encode("x"), "", new TextDecoder(), { maxLineLength: bad })).toThrow(
        RangeError,
      );
      expect(() => flushOpenAiSse("x", new TextDecoder(), { maxLineLength: bad })).toThrow(RangeError);
    }
  });

  it("rejects a bad limit before touching the decoder, so no bytes are lost", () => {
    const bytes = enc.encode(`${textLine("€")}\n`);
    const cut = bytes.indexOf(0xe2) + 2; // inside the 3-byte euro sign
    const decoder = new TextDecoder();
    expect(() => parseOpenAiSseChunk(bytes.subarray(0, cut), "", decoder, { maxLineLength: 0 })).toThrow(RangeError);
    const first = parseOpenAiSseChunk(bytes.subarray(0, cut), "", decoder);
    const second = parseOpenAiSseChunk(bytes.subarray(cut), first.newBuf, decoder);
    expect(texts(second.events)).toEqual(["€"]);
  });

  it("treats maxLineLength: undefined as the default", () => {
    expect(texts(runOpenAi([enc.encode(`${textLine("a")}\n`)], { maxLineLength: undefined }).events)).toEqual(["a"]);
  });
});

describe("chunking cannot change what is dropped", () => {
  const LIMIT = 80;
  const forged = textLine("FORGED");
  // The over-long line is garbage that contains a complete, valid-looking data: line.
  const hostile = `data: ${"a".repeat(120)}${forged}`;
  const stream = `${textLine("before")}\n${hostile}\n${textLine("after")}\n`;
  const bytes = enc.encode(stream);
  const expectEvents = ["before", "after"];

  it("never parses the tail of a dropped line, at every two-way split", () => {
    for (let at = 0; at <= bytes.length; at++) {
      const { events, skipped } = runOpenAi(cutAt(bytes, at), { maxLineLength: LIMIT });
      expect(texts(events), `split at ${String(at)}`).toEqual(expectEvents);
      expect(skipped.map((s) => s.reason), `split at ${String(at)}`).toEqual(["line-too-long"]);
    }
  });

  it("gives the same result at every three-way split and for fixed chunk sizes 1 to 40", () => {
    for (let first = 1; first < bytes.length; first += 7) {
      for (let second = first + 1; second < bytes.length; second += 11) {
        const { events, skipped } = runOpenAi(cutAt(bytes, first, second), { maxLineLength: LIMIT });
        expect(texts(events)).toEqual(expectEvents);
        expect(skipped).toHaveLength(1);
      }
    }
    for (let size = 1; size <= 40; size++) {
      const { events, skipped } = runOpenAi(fixed(bytes, size), { maxLineLength: LIMIT });
      expect(texts(events)).toEqual(expectEvents);
      expect(skipped).toHaveLength(1);
    }
  });

  it("drops the tail at the end of the stream too: a forged final line is not flushed", () => {
    const unterminated = enc.encode(`data: ${"a".repeat(120)}${forged}`);
    for (let at = 0; at <= unterminated.length; at++) {
      const { events, skipped } = runOpenAi(cutAt(unterminated, at), { maxLineLength: LIMIT });
      expect(events, `split at ${String(at)}`).toEqual([]);
      expect(skipped).toHaveLength(1);
    }
  });

  it("holds the leftover to maxLineLength + 1 characters however the junk is cut", () => {
    const junk = enc.encode("j".repeat(10_000));
    for (const size of [1, 7, 64, 999, 10_000]) {
      const { maxBuf, events, skipped } = runOpenAi(fixed(junk, size), { maxLineLength: 1000 });
      expect(maxBuf).toBeLessThanOrEqual(1001);
      expect(events).toEqual([]);
      expect(skipped).toHaveLength(1);
    }
  });
});

describe("the default limit", () => {
  const EIGHT_MIB = 8 * 1024 * 1024;

  it("stops an unterminated stream from growing without bound, then recovers at the next newline", () => {
    const decoder = new TextDecoder();
    const skipped: SkippedLine[] = [];
    const options: ParseOptions = { onSkippedLine: (s) => skipped.push(s) };
    let buf = "";
    const piece = enc.encode("z".repeat(1024 * 1024));
    for (let i = 0; i < 12; i++) {
      buf = parseOpenAiSseChunk(piece, buf, decoder, options).newBuf;
      expect(buf.length).toBeLessThanOrEqual(EIGHT_MIB + 1);
    }
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
    const { events } = parseOpenAiSseChunk(enc.encode(`tail\n${textLine("fine")}\n`), buf, decoder, options);
    expect(texts(events)).toEqual(["fine"]);
    expect(skipped).toHaveLength(1);
  });

  it("can be turned off with Infinity", () => {
    const content = "m".repeat(EIGHT_MIB + 10);
    const { events, skipped } = runOpenAi([enc.encode(`${textLine(content)}\n`)], { maxLineLength: Infinity });
    expect(texts(events)).toEqual([content]);
    expect(skipped).toEqual([]);
  });

  it("rejects the same line when the default applies", () => {
    const content = "m".repeat(EIGHT_MIB + 10);
    const { events, skipped } = runOpenAi([enc.encode(`${textLine(content)}\n`)]);
    expect(events).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });
});

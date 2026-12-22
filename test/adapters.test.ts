import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  anthropicSseParser,
  createParserTransformStream,
  flushAnthropicSse,
  flushOpenAiSse,
  iterateStream,
  openAiSseParser,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  type AnthropicSseEvent,
  type ChunkParser,
  type SseEvent,
} from "../src/index.js";

const OPENAI_WIRE =
  'data: {"choices":[{"delta":{"content":"東京は晴れ 🌤️"}}]}\r\n\r\n' +
  'data: {"choices":[{"delta":{"content":" demain"}}]}\n\n' +
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":\\"東京\\"}"}}]}}]}\r\n\r\n' +
  "data: [DONE]\r\n\r\n";

const ANTHROPIC_WIRE =
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Héllo 🌍"}}\n\n' +
  'event: message_stop\ndata: {"type":"message_stop"}\n\n';

const NO_FINAL_NEWLINE = 'data: {"choices":[{"delta":{"content":"tail"}}]}';

function referenceOpenAi(bytes: Uint8Array): SseEvent[] {
  const decoder = new TextDecoder();
  const r = parseOpenAiSseChunk(bytes, "", decoder);
  return [...r.events, ...flushOpenAiSse(r.newBuf, decoder)];
}

function referenceAnthropic(bytes: Uint8Array): AnthropicSseEvent[] {
  const decoder = new TextDecoder();
  const r = parseAnthropicSseChunk(bytes, "", decoder);
  return [...r.events, ...flushAnthropicSse(r.newBuf, decoder)];
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A ReadableStream that yields the given chunks. */
function streamOf(chunks: readonly (Uint8Array | string)[], hooks: { cancelled?: boolean; pulls?: number } = {}): ReadableStream<Uint8Array | string> {
  let i = 0;
  return new ReadableStream<Uint8Array | string>({
    pull(controller): void {
      hooks.pulls = (hooks.pulls ?? 0) + 1;
      const next = chunks[i++];
      if (next !== undefined) controller.enqueue(next);
      else controller.close();
    },
    cancel(): void {
      hooks.cancelled = true;
    },
  });
}

function oneByteChunks(bytes: Uint8Array): Uint8Array[] {
  return Array.from(bytes, (_, i) => bytes.slice(i, i + 1));
}

async function collect<E>(gen: AsyncIterable<E>): Promise<E[]> {
  const out: E[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

async function readAll<E>(stream: ReadableStream<E>): Promise<E[]> {
  const out: E[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

describe("iterateStream", () => {
  const bytes = encode(OPENAI_WIRE);
  const expected = referenceOpenAi(bytes);

  it("matches the manual parse loop for a whole ReadableStream", async () => {
    expect(expected.length).toBeGreaterThanOrEqual(3);
    expect(await collect(iterateStream(streamOf([bytes]), openAiSseParser))).toEqual(expected);
  });

  it("matches for 1-byte chunks, so UTF-8 split across chunks is decoded", async () => {
    expect(await collect(iterateStream(streamOf(oneByteChunks(bytes)), openAiSseParser))).toEqual(expected);
  });

  it("reads a fetch Response body", async () => {
    const response = new Response(new Blob([bytes]).stream());
    expect(response.body).not.toBeNull();
    if (response.body === null) return;
    const events = await collect(iterateStream(response.body, openAiSseParser));
    expect(events).toEqual(expected);
    expect(events.some((e) => e.type === "text" && e.content.includes("🌤️"))).toBe(true);
  });

  it("accepts string chunks from an async iterable and a sync iterable", async () => {
    async function* gen(): AsyncGenerator<string> {
      await Promise.resolve();
      yield OPENAI_WIRE.slice(0, 7);
      yield OPENAI_WIRE.slice(7);
    }
    expect(await collect(iterateStream(gen(), openAiSseParser))).toEqual(expected);
    expect(await collect(iterateStream([OPENAI_WIRE], openAiSseParser))).toEqual(expected);
  });

  it("works with the Anthropic parser", async () => {
    const a = encode(ANTHROPIC_WIRE);
    expect(await collect(iterateStream(streamOf(oneByteChunks(a)), anthropicSseParser))).toEqual(referenceAnthropic(a));
  });

  it("flushes a last line without a newline at EOF", async () => {
    const events = await collect(iterateStream(streamOf([NO_FINAL_NEWLINE]), openAiSseParser));
    expect(events).toEqual([{ type: "text", content: "tail" }]);
  });

  it("yields nothing for an empty stream", async () => {
    expect(await collect(iterateStream(streamOf([]), openAiSseParser))).toEqual([]);
    expect(await collect(iterateStream([], openAiSseParser))).toEqual([]);
  });

  it("does not flush when the consumer breaks early, and cancels the ReadableStream", async () => {
    const hooks: { cancelled?: boolean } = {};
    const source = streamOf([encode(NO_FINAL_NEWLINE + "\n\n"), encode(OPENAI_WIRE)], hooks);
    const seen: SseEvent[] = [];
    for await (const event of iterateStream(source, openAiSseParser)) {
      seen.push(event);
      break;
    }
    expect(seen).toEqual([{ type: "text", content: "tail" }]);
    expect(hooks.cancelled).toBe(true);
    expect(source.locked).toBe(false);
  });

  it("cancels the stream when the loop body throws, and rethrows", async () => {
    const hooks: { cancelled?: boolean } = {};
    // Two chunks, so the stream is still open (not closed by prefetch) when the consumer throws.
    const source = streamOf([bytes, bytes], hooks);
    await expect(
      (async (): Promise<void> => {
        for await (const _event of iterateStream(source, openAiSseParser)) {
          throw new Error("consumer failed");
        }
      })(),
    ).rejects.toThrow("consumer failed");
    expect(hooks.cancelled).toBe(true);
    expect(source.locked).toBe(false);
  });

  it("releases the lock when the stream ends normally, without cancelling", async () => {
    const hooks: { cancelled?: boolean } = {};
    const source = streamOf([bytes], hooks);
    await collect(iterateStream(source, openAiSseParser));
    expect(hooks.cancelled).toBeUndefined();
    expect(source.locked).toBe(false);
  });

  it("reads lazily: it does not pull the whole stream ahead of the consumer", async () => {
    const hooks: { pulls?: number } = {};
    const chunks = oneByteChunks(bytes);
    const source = streamOf(chunks, hooks);
    for await (const _event of iterateStream(source, openAiSseParser)) break;
    expect(hooks.pulls ?? 0).toBeLessThan(chunks.length);
  });

  it("rethrows a mid-stream reader error and releases the lock", async () => {
    let pulls = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller): void {
        pulls++;
        if (pulls === 1) controller.enqueue(encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
        else controller.error(new Error("connection reset"));
      },
    });
    const seen: SseEvent[] = [];
    await expect(
      (async (): Promise<void> => {
        for await (const event of iterateStream(source, openAiSseParser)) seen.push(event);
      })(),
    ).rejects.toThrow("connection reset");
    expect(seen).toEqual([{ type: "text", content: "a" }]);
    expect(source.locked).toBe(false);
  });

  it("calls return() on an async iterable when the consumer breaks, and survives a failing return()", async () => {
    let returned = 0;
    const iterable: AsyncIterable<string> = {
      [Symbol.asyncIterator](): AsyncIterator<string> {
        let sent = false;
        return {
          next: (): Promise<IteratorResult<string>> => {
            if (sent) return Promise.resolve({ done: true, value: undefined });
            sent = true;
            return Promise.resolve({ done: false, value: OPENAI_WIRE });
          },
          return: (): Promise<IteratorResult<string>> => {
            returned++;
            return Promise.reject(new Error("cleanup failed"));
          },
        };
      },
    };
    const seen: SseEvent[] = [];
    for await (const event of iterateStream(iterable, openAiSseParser)) {
      seen.push(event);
      break;
    }
    expect(seen.length).toBe(1);
    expect(returned).toBe(1);
  });

  it("does not call return() on an async iterable that ended normally", async () => {
    let returned = 0;
    async function* gen(): AsyncGenerator<string> {
      await Promise.resolve();
      try {
        yield OPENAI_WIRE;
      } finally {
        returned++;
      }
    }
    await collect(iterateStream(gen(), openAiSseParser));
    expect(returned).toBe(1); // the generator's own finally runs at its end, exactly once
  });

  it("rethrows an error from an async iterable", async () => {
    async function* gen(): AsyncGenerator<string> {
      await Promise.resolve();
      yield OPENAI_WIRE.slice(0, 20);
      throw new Error("iterable failed");
    }
    await expect(collect(iterateStream(gen(), openAiSseParser))).rejects.toThrow("iterable failed");
  });

  it("skips undefined chunks", async () => {
    const chunks = [undefined, OPENAI_WIRE] as unknown as string[];
    expect(await collect(iterateStream(chunks, openAiSseParser))).toEqual(expected);
  });

  it("rejects bad sources and bad chunk types", async () => {
    await expect(collect(iterateStream(null as unknown as string[], openAiSseParser))).rejects.toThrow(TypeError);
    await expect(collect(iterateStream(42 as unknown as string[], openAiSseParser))).rejects.toThrow(TypeError);
    await expect(collect(iterateStream([5] as unknown as string[], openAiSseParser))).rejects.toThrow(TypeError);
  });

  it("passes options through to parse and flush", async () => {
    const skipped: string[] = [];
    const wire = "data: {bad json}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}";
    const events = await collect(
      iterateStream(streamOf([wire]), openAiSseParser, { onSkippedLine: (s) => skipped.push(s.reason) }),
    );
    expect(skipped).toEqual(["invalid-json"]);
    expect(events).toEqual([{ type: "text", content: "ok" }]);
  });

  it("accepts a custom parser pair", async () => {
    const upper: ChunkParser<string> = {
      parse: (chunk) => ({ events: [new TextDecoder().decode(chunk).toUpperCase()], newBuf: "" }),
      flush: () => ["END"],
    };
    expect(await collect(iterateStream(["ab", "cd"], upper))).toEqual(["AB", "CD", "END"]);
  });
});

describe("createParserTransformStream", () => {
  const bytes = encode(OPENAI_WIRE);
  const expected = referenceOpenAi(bytes);

  it("pipes a Response body through to events", async () => {
    const response = new Response(new Blob([bytes]).stream());
    expect(response.body).not.toBeNull();
    if (response.body === null) return;
    const events = await readAll(response.body.pipeThrough(createParserTransformStream(openAiSseParser)));
    expect(events).toEqual(expected);
  });

  it("accepts string chunks and flushes a trailing line", async () => {
    const out = await readAll(streamOf([NO_FINAL_NEWLINE]).pipeThrough(createParserTransformStream(openAiSseParser)));
    expect(out).toEqual([{ type: "text", content: "tail" }]);
  });

  it("emits nothing for an empty stream", async () => {
    expect(await readAll(streamOf([]).pipeThrough(createParserTransformStream(openAiSseParser)))).toEqual([]);
  });

  it("works with the Anthropic parser", async () => {
    const a = encode(ANTHROPIC_WIRE);
    const out = await readAll(streamOf(oneByteChunks(a)).pipeThrough(createParserTransformStream(anthropicSseParser)));
    expect(out).toEqual(referenceAnthropic(a));
  });

  it("errors the stream on an invalid chunk type", async () => {
    const bad = streamOf([5] as unknown as string[]).pipeThrough(createParserTransformStream(openAiSseParser));
    await expect(readAll(bad)).rejects.toThrow(TypeError);
  });

  it("propagates a source error", async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.error(new Error("source broke"));
      },
    });
    await expect(readAll(source.pipeThrough(createParserTransformStream(openAiSseParser)))).rejects.toThrow("source broke");
  });

  it("cancelling the readable side cancels the source", async () => {
    const hooks: { cancelled?: boolean } = {};
    const piped = streamOf([bytes, bytes], hooks).pipeThrough(createParserTransformStream(openAiSseParser));
    const reader = piped.getReader();
    await reader.read();
    await reader.cancel("enough");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hooks.cancelled).toBe(true);
  });

  it("passes options through", async () => {
    const skipped: string[] = [];
    const out = await readAll(
      streamOf(["data: {bad}\n\n"]).pipeThrough(
        createParserTransformStream(openAiSseParser, { onSkippedLine: (s) => skipped.push(s.reason) }),
      ),
    );
    expect(out).toEqual([]);
    expect(skipped).toEqual(["invalid-json"]);
  });
});

describe("adapters over recorded live streams", () => {
  it("gives the same events as the manual loop for every live fixture", async () => {
    const dir = join(import.meta.dirname, "fixtures", "live");
    const { readdirSync } = await import("node:fs");
    for (const file of readdirSync(dir)) {
      const data = new Uint8Array(readFileSync(join(dir, file)));
      const anthropic = file.startsWith("anthropic");
      const parser = anthropic ? anthropicSseParser : openAiSseParser;
      const reference = anthropic ? referenceAnthropic(data) : referenceOpenAi(data);
      const iterated = await collect(iterateStream(streamOf(oneByteChunks(data)), parser as ChunkParser<unknown>));
      const piped = await readAll(
        streamOf(oneByteChunks(data)).pipeThrough(createParserTransformStream(parser as ChunkParser<unknown>)),
      );
      expect(iterated, file).toEqual(reference);
      expect(piped, file).toEqual(reference);
    }
  });
});

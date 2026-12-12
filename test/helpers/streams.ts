/** Shared helpers for feeding byte streams through the parsers in every way a network can cut them. */
import {
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  type AnthropicSseEvent,
  type ParseOptions,
  type SkippedLine,
  type SseEvent,
} from "../../src/index.js";

const encoder = new TextEncoder();

/** UTF-8 bytes of `text`. */
export function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

/** What one pass over a stream produced. */
export interface Run<E> {
  events: E[];
  skipped: SkippedLine[];
}

/** Which provider parser a run uses. */
type Provider = "openai" | "anthropic";

/** Parse `chunks` as one stream, then flush, the way the README's read loop does. */
function run<E>(
  provider: Provider,
  chunks: Iterable<Uint8Array>,
  options: ParseOptions = {},
): Run<E> {
  const skipped: SkippedLine[] = [];
  const merged: ParseOptions = {
    ...options,
    onSkippedLine: (s) => {
      skipped.push(s);
      options.onSkippedLine?.(s);
    },
  };
  const decoder = new TextDecoder();
  const events: unknown[] = [];
  let buf = "";
  for (const chunk of chunks) {
    const result =
      provider === "openai"
        ? parseOpenAiSseChunk(chunk, buf, decoder, merged)
        : parseAnthropicSseChunk(chunk, buf, decoder, merged);
    buf = result.newBuf;
    events.push(...result.events);
  }
  const tail = provider === "openai" ? flushOpenAiSse(buf, decoder, merged) : flushAnthropicSse(buf, decoder, merged);
  events.push(...tail);
  return { events: events as E[], skipped };
}

/** Run an OpenAI-compatible stream. */
export function runOpenAi(chunks: Iterable<Uint8Array>, options?: ParseOptions): Run<SseEvent> {
  return run<SseEvent>("openai", chunks, options);
}

/** Run an Anthropic stream. */
export function runAnthropic(chunks: Iterable<Uint8Array>, options?: ParseOptions): Run<AnthropicSseEvent> {
  return run<AnthropicSseEvent>("anthropic", chunks, options);
}

/** Cut `data` into pieces of at most `size` bytes. */
export function fixedChunks(data: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += size) out.push(data.slice(at, at + size));
  return out;
}

/** Every way to cut `data` into exactly two chunks. */
export function* everyTwoWaySplit(data: Uint8Array): Generator<Uint8Array[]> {
  for (let at = 0; at <= data.length; at++) yield [data.slice(0, at), data.slice(at)];
}

/** A small deterministic generator, so a failing random cut can be reproduced from its seed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cut `data` at random places into chunks of 1 to `maxSize` bytes. */
export function randomChunks(data: Uint8Array, seed: number, maxSize: number): Uint8Array[] {
  const next = seededRandom(seed);
  const out: Uint8Array[] = [];
  for (let at = 0; at < data.length; ) {
    const size = 1 + Math.floor(next() * maxSize);
    out.push(data.slice(at, at + size));
    at += size;
  }
  return out;
}

/** The same stream with every LF written as CRLF. */
export function toCrlf(text: string): string {
  return text.replaceAll("\n", "\r\n");
}

/** The same stream with a keep-alive comment between every pair of lines. */
export function withKeepAlives(text: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? line : `${line}\n: keep-alive`))
    .join("\n");
}

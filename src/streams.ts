/**
 * Async-iterator and Web Streams adapters over the chunk parsers.
 *
 * The adapters own the per-stream state the chunk functions leave to the
 * caller: the leftover `buf` and one streaming `TextDecoder`. They read only
 * what the consumer asks for, so backpressure stays with the source.
 *
 * @packageDocumentation
 */

import { flushAnthropicSse, parseAnthropicSseChunk, type AnthropicSseEvent } from "./anthropic.js";
import { flushGeminiSse, parseGeminiSseChunk, type GeminiSseEvent } from "./gemini.js";
import { flushOpenAiSse, parseOpenAiSseChunk, type SseEvent } from "./openai.js";
import { flushResponsesSse, parseResponsesSseChunk, type ResponsesSseEvent } from "./responses.js";
import type { ParseOptions, ParseResult, StreamDecoder } from "./types.js";

/** A chunk of a byte or text stream. */
export type StreamChunk = Uint8Array | string;

/**
 * A source of chunks: a web `ReadableStream` (such as `fetch`'s
 * `response.body`), an async iterable (a Node.js readable, a generator), or a
 * sync iterable of chunks.
 */
export type StreamSource<C extends StreamChunk = StreamChunk> =
  | ReadableStream<C>
  | AsyncIterable<C>
  | Iterable<C>;

/**
 * One of this package's parsers, as the pair of functions that reads a stream:
 * `parse` for each chunk and `flush` once at the end.
 */
export interface ChunkParser<E> {
  /** Parse one chunk. Same contract as `parseOpenAiSseChunk`. */
  parse(chunk: Uint8Array, buf: string, decoder: StreamDecoder, options?: ParseOptions): ParseResult<E>;
  /** Finish the stream. Same contract as `flushOpenAiSse`. */
  flush(buf: string, decoder: StreamDecoder, options?: ParseOptions): E[];
}

interface ReaderLike<C> {
  read(): Promise<{ done: boolean; value?: C | undefined }>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

/** Pulls chunks from a source one at a time and releases it when reading stops. */
interface ChunkCursor<C> {
  next(): Promise<{ done: boolean; value?: C | undefined }>;
  /** Stop early (consumer break, or an error): cancel or return the source, then release it. */
  stop(reason?: unknown): Promise<void>;
  /** Reading reached the end: release the source without cancelling it. */
  finish(): void;
}

function isReadableStream<C extends StreamChunk>(source: StreamSource<C>): source is ReadableStream<C> {
  return typeof (source as { getReader?: unknown }).getReader === "function";
}

function streamCursor<C>(stream: ReadableStream<C>): ChunkCursor<C> {
  const reader: ReaderLike<C> = stream.getReader();
  return {
    next: () => reader.read(),
    async stop(reason?: unknown): Promise<void> {
      try {
        await reader.cancel(reason);
      } catch {
        // The stream already errored or was cancelled; the lock is released below either way.
      } finally {
        reader.releaseLock();
      }
    },
    finish: (): void => {
      reader.releaseLock();
    },
  };
}

function iterableCursor<C>(source: AsyncIterable<C> | Iterable<C>): ChunkCursor<C> {
  const asyncIterator = (source as Partial<AsyncIterable<C>>)[Symbol.asyncIterator];
  const iterator: AsyncIterator<C> | Iterator<C> =
    typeof asyncIterator === "function"
      ? asyncIterator.call(source)
      : (source as Iterable<C>)[Symbol.iterator]();
  return {
    next: async (): Promise<{ done: boolean; value?: C | undefined }> => {
      const result = await iterator.next();
      return { done: result.done === true, value: result.value as C | undefined };
    },
    async stop(reason?: unknown): Promise<void> {
      try {
        await iterator.return?.(reason);
      } catch {
        // The source's own cleanup failed; the consumer's break or the original error stands.
      }
    },
    finish: () => undefined,
  };
}

function openCursor<C extends StreamChunk>(source: StreamSource<C>): ChunkCursor<C> {
  const raw: unknown = source;
  if (raw === null || typeof raw !== "object") {
    throw new TypeError("iterateStream: source must be a ReadableStream or an (async) iterable of chunks");
  }
  return isReadableStream(source) ? streamCursor(source) : iterableCursor(source);
}

/** Per-stream parser state: leftover text and the streaming decoder. */
class ParserState<E> {
  private buf = "";
  private readonly decoder: StreamDecoder = new TextDecoder();
  private readonly encoder = new TextEncoder();

  constructor(
    private readonly parser: ChunkParser<E>,
    private readonly options: ParseOptions | undefined,
  ) {}

  push(chunk: StreamChunk): E[] {
    let bytes: Uint8Array;
    if (typeof chunk === "string") bytes = this.encoder.encode(chunk);
    else if (chunk instanceof Uint8Array) bytes = chunk;
    else throw new TypeError("stream chunks must be Uint8Array (or Buffer) or string");
    const result = this.parser.parse(bytes, this.buf, this.decoder, this.options);
    this.buf = result.newBuf;
    return result.events;
  }

  flush(): E[] {
    return this.parser.flush(this.buf, this.decoder, this.options);
  }
}

/**
 * Parse a stream of chunks into events, one event at a time.
 *
 * Reads `source` lazily, yields each event as soon as its line is complete,
 * and at the end of the stream yields whatever `flush` recovers (a last line
 * without a newline, and bytes left in the decoder). String chunks are encoded
 * as UTF-8.
 *
 * If the consumer stops early (`break`, `return()`, or an exception in the
 * loop body), the source is cancelled: a `ReadableStream` is cancelled and its
 * lock released, and an iterable's `return()` is called. If the source fails
 * mid-stream, its error is rethrown and the source is released. No flush runs
 * in either case, because the stream did not end.
 *
 * @param source - A `ReadableStream` of bytes or strings, or an async or sync iterable of them.
 * @param parser - The parser pair, for example `openAiSseParser` or `anthropicSseParser`.
 * @param options - Options passed to every parse and flush call.
 */
async function* drainCursor<E, C extends StreamChunk>(cursor: ReturnType<typeof openCursor<C>>, state: ParserState<E>): AsyncGenerator<E, void, undefined> {
  for (;;) {
    const { done, value } = await cursor.next();
    if (done) break;
    if (value !== undefined) yield* state.push(value);
  }
}

/** Iterate parsed events from a ReadableStream or sync/async iterable of chunks. */
export async function* iterateStream<E, C extends StreamChunk = StreamChunk>(
  source: StreamSource<C>,
  parser: ChunkParser<E>,
  options?: ParseOptions,
): AsyncGenerator<E, void, undefined> {
  const cursor = openCursor(source);
  const state = new ParserState(parser, options);
  let ended = false;
  try {
    yield* drainCursor(cursor, state);
    ended = true;
    yield* state.flush();
  } finally {
    if (ended) cursor.finish();
    else await cursor.stop();
  }
}

/**
 * A `TransformStream` that turns chunks of bytes or text into parsed events.
 *
 * `response.body.pipeThrough(createParserTransformStream(openAiSseParser))`
 * gives a stream of events. Events are enqueued as their lines complete, and
 * the flush at the end of the input emits what the parser's `flush` recovers.
 * If the readable side is cancelled, the writable side is aborted and the
 * source stops, as with any `TransformStream`.
 *
 * A new transform is needed for each stream.
 *
 * @param parser - The parser pair, for example `openAiSseParser` or `anthropicSseParser`.
 * @param options - Options passed to every parse and flush call.
 */
export function createParserTransformStream<E, C extends StreamChunk = StreamChunk>(
  parser: ChunkParser<E>,
  options?: ParseOptions,
): TransformStream<C, E> {
  const state = new ParserState(parser, options);
  return new TransformStream<C, E>({
    transform(chunk, controller): void {
      for (const event of state.push(chunk)) controller.enqueue(event);
    },
    flush(controller): void {
      for (const event of state.flush()) controller.enqueue(event);
    },
  });
}

/** The OpenAI-compatible parser, for {@link iterateStream} and {@link createParserTransformStream}. */
export const openAiSseParser: ChunkParser<SseEvent> = {
  parse: parseOpenAiSseChunk,
  flush: flushOpenAiSse,
};

/** The Anthropic parser, for {@link iterateStream} and {@link createParserTransformStream}. */
export const anthropicSseParser: ChunkParser<AnthropicSseEvent> = {
  parse: parseAnthropicSseChunk,
  flush: flushAnthropicSse,
};

/** The OpenAI / xAI Responses API parser, for {@link iterateStream} and {@link createParserTransformStream}. */
export const responsesSseParser: ChunkParser<ResponsesSseEvent> = {
  parse: parseResponsesSseChunk,
  flush: flushResponsesSse,
};

/** The native Google Gemini SSE parser, for {@link iterateStream} and {@link createParserTransformStream}. */
export const geminiSseParser: ChunkParser<GeminiSseEvent> = {
  parse: parseGeminiSseChunk,
  flush: flushGeminiSse,
};

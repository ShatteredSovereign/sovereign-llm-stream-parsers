/**
 * Type-level smoke test: compiled with `tsc --noEmit` against the installed
 * package's declarations. It must compile under strict consumer settings.
 */
import {
  accumulateAnthropicToolUse,
  accumulateToolCallDelta,
  anthropicSseParser,
  createParserTransformStream,
  iterateStream,
  openAiSseParser,
  parsePartialJson,
  type PartialJsonResult,
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseAnthropicSseLine,
  parseOpenAiSseChunk,
  type AccumulatedAnthropicToolUse,
  type AccumulatedToolCall,
  type AnthropicSseEvent,
  type ParseOptions,
  type SseEvent,
  type SkippedLine,
} from "sovereign-llm-stream-parsers";

const options: ParseOptions = {
  maxLineLength: 1_000_000,
  onSkippedLine: (s: SkippedLine) => console.warn(s.reason, s.line),
};

export async function readOpenAi(res: Response): Promise<string> {
  const decoder = new TextDecoder();
  const calls = new Map<number, AccumulatedToolCall>();
  let buf = "";
  let text = "";
  const handle = (evt: SseEvent): void => {
    switch (evt.type) {
      case "text":
        text += evt.content;
        break;
      case "tool_call":
        accumulateToolCallDelta(calls, evt);
        break;
      case "usage":
        console.log(evt.promptTokens, evt.completionTokens, evt.cachedTokens ?? 0);
        break;
      case "finish":
        console.log(evt.reason);
        break;
      case "error":
        throw new Error(evt.message ?? evt.errorType ?? "stream error");
      case "done":
        break;
    }
  };
  if (!res.body) return text;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const { events, newBuf } = parseOpenAiSseChunk(value, buf, decoder, options);
    buf = newBuf;
    events.forEach(handle);
  }
  flushOpenAiSse(buf, decoder, options).forEach(handle);
  return text;
}

export function anthropicText(chunk: Uint8Array): string {
  const decoder = new TextDecoder();
  const { events, newBuf } = parseAnthropicSseChunk(chunk, "", decoder);
  const all: AnthropicSseEvent[] = [...events, ...flushAnthropicSse(newBuf, decoder)];
  const single = parseAnthropicSseLine('data: {"type":"message_stop"}');
  if (single) all.push(single);
  return all
    .map((e) => (e.type === "content_block_delta" && e.delta.type === "text_delta" ? e.delta.text : ""))
    .join("");
}

/** The README's recommended handler: known events, a `default` for the rest (`ping` is one of the known ones). */
export function anthropicStop(evt: AnthropicSseEvent): string | undefined {
  switch (evt.type) {
    case "message_delta":
      return evt.delta?.stop_reason ?? undefined;
    case "error":
      throw new Error(evt.error?.message ?? "stream error");
    case "ping":
      return undefined;
    default:
      return undefined;
  }
}

/** Rebuild Anthropic tool inputs the way the README shows. */
export function anthropicToolInputs(events: AnthropicSseEvent[]): unknown[] {
  const blocks = new Map<number, AccumulatedAnthropicToolUse>();
  for (const evt of events) accumulateAnthropicToolUse(blocks, evt);
  return [...blocks.values()].filter((b) => b.complete && !b.serverTool).map((b) => JSON.parse(b.arguments || "{}") as unknown);
}

/** New in this release: stream adapters and partial JSON, typed against the installed declarations. */
export async function adaptedText(res: Response): Promise<string> {
  let text = "";
  if (!res.body) return text;
  for await (const event of iterateStream(res.body, openAiSseParser)) {
    if (event.type === "text") text += event.content;
  }
  return text;
}

export function anthropicEvents(body: ReadableStream<Uint8Array>): ReadableStream<AnthropicSseEvent> {
  return body.pipeThrough(createParserTransformStream(anthropicSseParser));
}

export function partialArguments(args: string): string {
  const result: PartialJsonResult = parsePartialJson(args, { maxDepth: 32 });
  return result.ok ? JSON.stringify(result.value) + (result.complete ? "" : " (partial)") : "(unreadable)";
}

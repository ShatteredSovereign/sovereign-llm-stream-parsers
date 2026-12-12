/**
 * Streams recorded from the live APIs on 2026-12-12 (claude-haiku-5-5 on the
 * Messages API, gemini-3.5-flash-lite on Gemini's OpenAI-compatible endpoint,
 * gpt-6-luna on OpenAI chat completions, grok-4.3 on xAI chat completions),
 * byte for byte as they arrived, replayed under every chunking.
 *
 * The hand-written fixtures in providers.ts follow the documentation; these
 * pin what the servers actually sent, so a parser change that breaks a real
 * stream fails here even when the documented shape still parses.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  accumulateAnthropicToolUse,
  accumulateToolCallDelta,
  type AccumulatedAnthropicToolUse,
  type AccumulatedToolCall,
} from "../src/index.js";
import { everyTwoWaySplit, fixedChunks, randomChunks, runAnthropic, runOpenAi } from "./helpers/streams.js";

/** The raw bytes of one recording. */
function recording(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL("./fixtures/live/" + name + ".sse", import.meta.url)));
}

/** What a consumer rebuilds from a stream: the text, the tool calls and how it ended. */
interface Outcome {
  text: string;
  calls: { id: string; name: string; arguments: string }[];
  finish: string | null;
  ended: boolean;
  skipped: number;
}

function openAiOutcome(chunks: Iterable<Uint8Array>): Outcome {
  const { events, skipped } = runOpenAi(chunks);
  const calls = new Map<number, AccumulatedToolCall>();
  const out: Outcome = { text: "", calls: [], finish: null, ended: false, skipped: skipped.length };
  for (const evt of events) {
    if (evt.type === "text") out.text += evt.content;
    else if (evt.type === "tool_call") accumulateToolCallDelta(calls, evt);
    else if (evt.type === "finish") out.finish = evt.reason;
    else if (evt.type === "done") out.ended = true;
  }
  out.calls = [...calls.values()].map(({ id, name, arguments: args }) => ({ id, name, arguments: args }));
  return out;
}

function anthropicOutcome(chunks: Iterable<Uint8Array>): Outcome {
  const { events, skipped } = runAnthropic(chunks);
  const blocks = new Map<number, AccumulatedAnthropicToolUse>();
  const out: Outcome = { text: "", calls: [], finish: null, ended: false, skipped: skipped.length };
  for (const evt of events) {
    accumulateAnthropicToolUse(blocks, evt);
    if (evt.type === "content_block_delta" && evt.delta.type === "text_delta") out.text += evt.delta.text;
    else if (evt.type === "message_delta" && evt.delta?.stop_reason) out.finish = evt.delta.stop_reason;
    else if (evt.type === "message_stop") out.ended = true;
  }
  for (const b of blocks.values()) {
    expect(b.complete).toBe(true);
    out.calls.push({ id: b.id, name: b.name, arguments: b.arguments });
  }
  return out;
}

const TEXT = "one, two, three, four, five, six, seven, eight, nine, ten, eleven, twelve, done";
const cities = (o: Outcome): unknown[] => o.calls.map((c) => (JSON.parse(c.arguments) as { city: unknown }).city);

const CASES = [
  { name: "anthropic-text", outcome: anthropicOutcome, text: TEXT, finish: "end_turn", cities: [] },
  { name: "anthropic-tool", outcome: anthropicOutcome, text: "", finish: "tool_use", cities: ["Paris"] },
  { name: "anthropic-parallel", outcome: anthropicOutcome, text: "", finish: "tool_use", cities: ["Paris", "Tokyo", "Lima"] },
  { name: "gemini-text", outcome: openAiOutcome, text: TEXT, finish: "stop", cities: [] },
  { name: "gemini-tool", outcome: openAiOutcome, text: "", finish: "stop", cities: ["Paris"] },
  // Gemini sends each parallel call whole, with no index: the case 0.3.0 fixed.
  { name: "gemini-parallel", outcome: openAiOutcome, text: "", finish: "stop", cities: ["Paris", "Tokyo", "Lima"] },
  { name: "openai-text", outcome: openAiOutcome, text: TEXT, finish: "stop", cities: [] },
  { name: "openai-tool", outcome: openAiOutcome, text: "", finish: "tool_calls", cities: ["Paris"] },
  { name: "openai-parallel", outcome: openAiOutcome, text: "", finish: "tool_calls", cities: ["Paris", "Tokyo", "Lima"] },
  // grok-4.3 put a newline before "done"; reasoning_content deltas must not leak into the text.
  { name: "xai-text", outcome: openAiOutcome, text: TEXT.replace(", done", "\ndone"), finish: "stop", cities: [] },
  { name: "xai-tool", outcome: openAiOutcome, text: "", finish: "tool_calls", cities: ["Paris"] },
  // xAI sends each parallel call whole, with its index.
  { name: "xai-parallel", outcome: openAiOutcome, text: "", finish: "tool_calls", cities: ["Paris", "Tokyo", "Lima"] },
] as const;

describe.each(CASES.map((c) => [c.name, c] as const))("live recording %s", (_name, c) => {
  const raw = recording(c.name);
  const whole = c.outcome([raw]);

  it("rebuilds the text, the tool calls and the stop reason the server sent", () => {
    expect(whole.text).toBe(c.text);
    expect(cities(whole)).toEqual(c.cities);
    expect(new Set(whole.calls.map((k) => k.id)).size).toBe(whole.calls.length);
    for (const call of whole.calls) expect(call.name).toBe("get_weather");
    expect(whole.finish).toBe(c.finish);
    expect(whole.ended).toBe(true);
    expect(whole.skipped).toBe(0);
  });

  it("gives the same result at every two-way split", () => {
    for (const parts of everyTwoWaySplit(raw)) expect(c.outcome(parts)).toEqual(whole);
  });

  it("gives the same result one byte at a time and in random chunks", () => {
    expect(c.outcome(fixedChunks(raw, 1))).toEqual(whole);
    for (let seed = 1; seed <= 25; seed++) expect(c.outcome(randomChunks(raw, seed, 64))).toEqual(whole);
  });
});

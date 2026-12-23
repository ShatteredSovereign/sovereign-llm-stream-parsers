import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  accumulateAnthropicToolUse,
  accumulateToolCallDelta,
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  parsePartialJson,
} from "../src/index.js";
import type {
  AccumulatedAnthropicToolUse,
  AccumulatedToolCall,
  AnthropicSseEvent,
  ParseOptions,
  PartialJsonOptions,
  SkippedLine,
  SseEvent,
} from "../src/index.js";

interface ManifestCase {
  id: string;
  category: "happy" | "edge" | "hostile";
  description: string;
  input: string;
  expected: string;
}

interface Manifest {
  conformanceVersion: string;
  suite: string;
  cases: ManifestCase[];
}

interface OpenAiCaseInput {
  operation: "openai_sse";
  chunks: string[];
  options?: { maxLineLength?: number };
  accumulateToolCalls?: boolean;
}

interface AnthropicCaseInput {
  operation: "anthropic_sse";
  chunks: string[];
  options?: { maxLineLength?: number };
  accumulateToolUse?: boolean;
}

interface PartialJsonCaseInput {
  operation: "partial_json";
  input: string;
  options?: PartialJsonOptions;
}

type CaseInput = OpenAiCaseInput | AnthropicCaseInput | PartialJsonCaseInput;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = path.resolve(__dirname, "..", "conformance");
const manifest = JSON.parse(
  readFileSync(path.join(CONFORMANCE_DIR, "manifest.json"), "utf8"),
) as Manifest;

const encoder = new TextEncoder();

function canonicalize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sortSkipped(lines: readonly SkippedLine[]): SkippedLine[] {
  return [...lines].sort((a, b) => (a.reason + "\0" + a.line).localeCompare(b.reason + "\0" + b.line));
}

function runOpenAiStream(
  chunks: readonly string[],
  options?: { maxLineLength?: number },
): { events: SseEvent[]; skippedLines: SkippedLine[] } {
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  const skippedLines: SkippedLine[] = [];
  const parseOpts: ParseOptions = {
    ...(options?.maxLineLength !== undefined ? { maxLineLength: options.maxLineLength } : {}),
    onSkippedLine: (skipped) => skippedLines.push(skipped),
  };

  let buf = "";
  for (const chunk of chunks) {
    const res = parseOpenAiSseChunk(encoder.encode(chunk), buf, decoder, parseOpts);
    events.push(...res.events);
    buf = res.newBuf;
  }
  events.push(...flushOpenAiSse(buf, decoder, parseOpts));
  return { events, skippedLines };
}

function runAnthropicStream(
  chunks: readonly string[],
  options?: { maxLineLength?: number },
): { events: AnthropicSseEvent[]; skippedLines: SkippedLine[] } {
  const decoder = new TextDecoder();
  const events: AnthropicSseEvent[] = [];
  const skippedLines: SkippedLine[] = [];
  const parseOpts: ParseOptions = {
    ...(options?.maxLineLength !== undefined ? { maxLineLength: options.maxLineLength } : {}),
    onSkippedLine: (skipped) => skippedLines.push(skipped),
  };

  let buf = "";
  for (const chunk of chunks) {
    const res = parseAnthropicSseChunk(encoder.encode(chunk), buf, decoder, parseOpts);
    events.push(...res.events);
    buf = res.newBuf;
  }
  events.push(...flushAnthropicSse(buf, decoder, parseOpts));
  return { events, skippedLines };
}

describe("JSON conformance suite", () => {
  it("loads a valid v1.0 manifest with all categories covered", () => {
    expect(manifest.conformanceVersion).toBe("1.0");
    expect(manifest.suite).toBe("sovereign-llm-stream-parsers");
    const categories = new Set(manifest.cases.map((c) => c.category));
    expect(categories.has("happy")).toBe(true);
    expect(categories.has("edge")).toBe(true);
    expect(categories.has("hostile")).toBe(true);
  });

  for (const entry of manifest.cases) {
    it(`[${entry.category}] ${entry.id}: ${entry.description}`, () => {
      const input = JSON.parse(
        readFileSync(path.join(CONFORMANCE_DIR, entry.input), "utf8"),
      ) as CaseInput;
      const expected = JSON.parse(
        readFileSync(path.join(CONFORMANCE_DIR, entry.expected), "utf8"),
      ) as unknown;

      if (input.operation === "openai_sse") {
        const chunked = runOpenAiStream(input.chunks, input.options);
        const single = runOpenAiStream([input.chunks.join("")], input.options);
        expect(canonicalize(single.events)).toEqual(canonicalize(chunked.events));
        expect(sortSkipped(single.skippedLines)).toEqual(sortSkipped(chunked.skippedLines));

        const actual: Record<string, unknown> = {
          events: chunked.events,
          skippedLines: chunked.skippedLines,
        };
        if (input.accumulateToolCalls) {
          const map = new Map<number, AccumulatedToolCall>();
          for (const ev of chunked.events) {
            if (ev.type === "tool_call") {
              accumulateToolCallDelta(map, ev);
            }
          }
          actual["accumulatedToolCalls"] = [...map.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, v]) => v);
        }
        expect(canonicalize(actual)).toEqual(expected);
        return;
      }

      if (input.operation === "anthropic_sse") {
        const chunked = runAnthropicStream(input.chunks, input.options);
        const single = runAnthropicStream([input.chunks.join("")], input.options);
        expect(canonicalize(single.events)).toEqual(canonicalize(chunked.events));
        expect(sortSkipped(single.skippedLines)).toEqual(sortSkipped(chunked.skippedLines));

        const actual: Record<string, unknown> = {
          events: chunked.events,
          skippedLines: chunked.skippedLines,
        };
        if (input.accumulateToolUse) {
          const map = new Map<number, AccumulatedAnthropicToolUse>();
          for (const ev of chunked.events) {
            accumulateAnthropicToolUse(map, ev);
          }
          actual["accumulatedToolUse"] = [...map.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, v]) => v);
        }
        expect(canonicalize(actual)).toEqual(expected);
        return;
      }

      const actual = parsePartialJson(input.input, input.options);
      expect(canonicalize(actual)).toEqual(expected);
    });
  }
});

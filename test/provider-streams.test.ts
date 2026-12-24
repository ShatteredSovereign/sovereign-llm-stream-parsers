/** Provider transcripts replayed under every chunking and framing a network can produce. */
import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_FIXTURES,
  OPENAI_FIXTURES,
  type Fixture,
} from "./fixtures/providers.js";
import {
  bytes,
  everyTwoWaySplit,
  fixedChunks,
  randomChunks,
  runAnthropic,
  runOpenAi,
  toCrlf,
  withKeepAlives,
  type Run,
} from "./helpers/streams.js";

/** One parser under test, so both providers share the same invariants. */
interface Subject<E> {
  label: string;
  fixtures: readonly Fixture<E>[];
  run: (chunks: Iterable<Uint8Array>) => Run<E>;
}

const OPENAI: Subject<unknown> = { label: "OpenAI-compatible", fixtures: OPENAI_FIXTURES, run: runOpenAi };
const ANTHROPIC: Subject<unknown> = { label: "Anthropic", fixtures: ANTHROPIC_FIXTURES, run: runAnthropic };

describe.each([OPENAI, ANTHROPIC])("$label transcripts", (subject) => {
  describe.each(subject.fixtures.map((f) => [f.name, f] as const))("%s", (_name, fixture) => {
    const whole = bytes(fixture.text);

    it("parses to the documented events in one chunk, with nothing skipped", () => {
      const result = subject.run([whole]);
      expect(result.events).toEqual(fixture.expected);
      expect(result.skipped).toEqual([]);
    });

    it("gives the same events at every two-way split, including inside multi-byte characters", () => {
      for (const chunks of everyTwoWaySplit(whole)) {
        expect(subject.run(chunks).events).toEqual(fixture.expected);
      }
    });

    it("gives the same events one byte at a time", () => {
      expect(subject.run(fixedChunks(whole, 1)).events).toEqual(fixture.expected);
    });

    it("gives the same events under 50 random chunkings", () => {
      for (let seed = 1; seed <= 50; seed++) {
        expect(subject.run(randomChunks(whole, seed, 40)).events).toEqual(fixture.expected);
      }
    });

    it("gives the same events with CRLF line endings, split anywhere", () => {
      const crlf = bytes(toCrlf(fixture.text));
      expect(subject.run([crlf]).events).toEqual(fixture.expected);
      for (const chunks of everyTwoWaySplit(crlf)) {
        expect(subject.run(chunks).events).toEqual(fixture.expected);
      }
    });

    it("ignores keep-alive comments between every line", () => {
      const noisy = bytes(withKeepAlives(fixture.text));
      const result = subject.run(fixedChunks(noisy, 7));
      expect(result.events).toEqual(fixture.expected);
      expect(result.skipped).toEqual([]);
    });

    it("keeps the last event when the stream ends without a trailing newline", () => {
      const trimmed = bytes(fixture.text.replace(/\n+$/, ""));
      expect(subject.run(fixedChunks(trimmed, 11)).events).toEqual(fixture.expected);
    });

    it("keeps the events before a truncated stream and reports the cut line", () => {
      const cut = bytes(fixture.text.slice(0, fixture.text.lastIndexOf("data: ") + 8));
      const result = subject.run([cut]);
      expect(fixture.expected.slice(0, result.events.length)).toEqual(result.events);
      expect(result.events.length).toBeLessThan(fixture.expected.length);
      expect(result.skipped.map((s) => s.reason)).toEqual(["invalid-json"]);
    });
  });
});

describe("provider specifics", () => {
  it("reports a usage event for each xAI chunk that carries one, so the caller must keep the latest", () => {
    const xai = OPENAI_FIXTURES.find((f) => f.name.startsWith("xai"))!;
    const usages = runOpenAi([bytes(xai.text)]).events.filter((e) => e.type === "usage");
    expect(usages.map((u) => u.completionTokens)).toEqual([1, 2, 20, 20]);
  });

  it("emits xAI reasoning_content as a reasoning event without leaking into text", () => {
    const line = 'data: {"choices":[{"index":0,"delta":{"reasoning_content":"thinking","role":"assistant"}}]}\n';
    expect(runOpenAi([bytes(line)]).events).toEqual([{ type: "reasoning", content: "thinking" }]);
  });

  it("reads Gemini's finish_reason stop after a function call as a plain stop", () => {
    const events = runOpenAi([bytes(OPENAI_FIXTURES.find((f) => f.name.startsWith("gemini openai-compat tool"))!.text)]).events;
    expect(events.filter((e) => e.type === "finish")).toEqual([{ type: "finish", reason: "stop" }]);
  });

  it("passes Anthropic ping, server tool and citation events through at runtime", () => {
    const types = runAnthropic([bytes(ANTHROPIC_FIXTURES[3]!.text)]).events.map((e) => e.type);
    expect(types).toContain("content_block_start");
    const ping = runAnthropic([bytes('event: ping\ndata: {"type": "ping"}\n\n')]);
    expect(ping.events).toEqual([{ type: "ping" }]);
  });

  it("accepts a UTF-8 byte order mark at the start of the stream", () => {
    const withBom = bytes(`\uFEFF${OPENAI_FIXTURES[0]!.text}`);
    expect(runOpenAi([withBom]).events).toEqual(OPENAI_FIXTURES[0]!.expected);
  });
});

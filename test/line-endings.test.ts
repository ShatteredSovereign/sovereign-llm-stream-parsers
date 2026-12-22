/** Line terminators: the SSE specification allows LF, CRLF and a lone CR, and the parsers must treat all three alike. */
import { describe, expect, it } from "vitest";
import type { SkippedLine } from "../src/index.js";
import { bytes, everyTwoWaySplit, fixedChunks, randomChunks, runAnthropic, runOpenAi } from "./helpers/streams.js";

const OPENAI_LINES = [
  'data: {"choices":[{"delta":{"content":"Héllo 👋🏽"}}]}',
  "",
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{\\"a\\":1}"}}]}}]}',
  "",
  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
  "",
  "data: [DONE]",
  "",
];

const ANTHROPIC_LINES = [
  "event: content_block_delta",
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"€uro"}}',
  "",
  "event: ping",
  'data: {"type":"ping"}',
  "",
  'data: {"type":"message_stop"}',
  "",
];

const EXPECTED_OPENAI = runOpenAi([bytes(OPENAI_LINES.join("\n"))]).events;
const EXPECTED_ANTHROPIC = runAnthropic([bytes(ANTHROPIC_LINES.join("\n"))]).events;

describe("lone CR line endings", () => {
  it("sanity: the reference stream yields the four OpenAI events and three Anthropic events", () => {
    expect(EXPECTED_OPENAI.map((e) => e.type)).toEqual(["text", "tool_call", "finish", "done"]);
    expect(EXPECTED_ANTHROPIC.map((e) => e.type)).toEqual(["content_block_delta", "ping", "message_stop"]);
  });

  it("reads an OpenAI stream framed with CR only", () => {
    expect(runOpenAi([bytes(OPENAI_LINES.join("\r"))]).events).toEqual(EXPECTED_OPENAI);
  });

  it("reads an Anthropic stream framed with CR only", () => {
    expect(runAnthropic([bytes(ANTHROPIC_LINES.join("\r"))]).events).toEqual(EXPECTED_ANTHROPIC);
  });

  it("gives the same events at every two-way split, one byte at a time, and in random chunks", () => {
    const data = bytes(OPENAI_LINES.join("\r"));
    for (const chunks of everyTwoWaySplit(data)) expect(runOpenAi(chunks).events).toEqual(EXPECTED_OPENAI);
    expect(runOpenAi(fixedChunks(data, 1)).events).toEqual(EXPECTED_OPENAI);
    for (let run = 0; run < 100; run++) expect(runOpenAi(randomChunks(data, run + 1, 1 + (run % 9))).events).toEqual(EXPECTED_OPENAI);
  });

  it("emits a final line that ends in a CR, or in no terminator, at flush", () => {
    expect(runOpenAi([bytes('data: {"choices":[{"delta":{"content":"a"}}]}\r')]).events).toEqual([{ type: "text", content: "a" }]);
    expect(runOpenAi([bytes('data: {"choices":[{"delta":{"content":"a"}}]}')]).events).toEqual([{ type: "text", content: "a" }]);
  });

  it("reads a stream that mixes LF, CRLF and CR", () => {
    const text = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: {"choices":[{"delta":{"content":"b"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"c"}}]}\r\rdata: [DONE]\r\n';
    const expected = [{ type: "text", content: "a" }, { type: "text", content: "b" }, { type: "text", content: "c" }, { type: "done" }];
    expect(runOpenAi([bytes(text)]).events).toEqual(expected);
    expect(runOpenAi(fixedChunks(bytes(text), 1)).events).toEqual(expected);
  });

  it("keeps CRLF working when the CR and the LF arrive in different chunks", () => {
    const data = bytes(OPENAI_LINES.join("\r\n"));
    for (const chunks of everyTwoWaySplit(data)) expect(runOpenAi(chunks).events).toEqual(EXPECTED_OPENAI);
  });
});

describe("lone CR with maxLineLength", () => {
  const long = 'data: {"choices":[{"delta":{"content":"' + "x".repeat(100) + '"}}]}';
  const next = 'data: {"choices":[{"delta":{"content":"after"}}]}';

  it("drops an over-long line that ends in a CR, reports it once, and parses the next line", () => {
    const data = bytes(long + "\r" + next + "\r");
    for (const chunks of [[data], fixedChunks(data, 1), fixedChunks(data, 7)]) {
      const skipped: SkippedLine[] = [];
      const { events } = runOpenAi(chunks, { maxLineLength: 50, onSkippedLine: (s) => skipped.push(s) });
      expect(events).toEqual([{ type: "text", content: "after" }]);
      expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
    }
  });

  it("discards the rest of an over-long line up to the next CR, so a forged data line inside it is never parsed", () => {
    const forged = long + ' data: {"choices":[{"delta":{"content":"forged"}}]}';
    const data = bytes(forged + "\r" + next + "\r");
    const { events } = runOpenAi(fixedChunks(data, 5), { maxLineLength: 50 });
    expect(events).toEqual([{ type: "text", content: "after" }]);
  });
});

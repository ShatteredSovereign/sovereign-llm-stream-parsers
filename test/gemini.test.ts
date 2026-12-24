/** Unit and adversarial tests for the native Google Gemini SSE parser. */
import { describe, expect, it } from "vitest";
import {
  createParserTransformStream,
  flushGeminiSse,
  geminiSseParser,
  iterateStream,
  parseGeminiSseChunk,
  type GeminiSseEvent,
  type SkippedLine,
} from "../src/index.js";

const enc = new TextEncoder();

function parseAll(wire: string, skipped?: SkippedLine[]): GeminiSseEvent[] {
  const decoder = new TextDecoder();
  const opts = skipped ? { onSkippedLine: (s: SkippedLine): void => { skipped.push(s); } } : undefined;
  const { events, newBuf } = parseGeminiSseChunk(enc.encode(wire), "", decoder, opts);
  return [...events, ...flushGeminiSse(newBuf, decoder, opts)];
}

describe("parseGeminiSseChunk & flushGeminiSse", () => {
  it("parses thought parts, text parts, function calls, finish, usage, and promptFeedback", () => {
    const wire = [
      'data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"Reasoning...","thought":true},{"text":"Hello!"}]}}]}',
      'data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"functionCall":{"id":"fc_1","name":"get_weather","args":{"city":"Lake Charles"}}},{"functionCall":{"name":"no_args"}}]},"finishReason":"STOP","finishMessage":"Done"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":12,"thoughtsTokenCount":8,"cachedContentTokenCount":5,"toolUsePromptTokenCount":3,"totalTokenCount":40}}',
      'data: {"promptFeedback":{"blockReason":"SAFETY","blockReasonMessage":"Blocked","safetyRatings":[{"category":"HARM_CATEGORY_HATE_SPEECH","probability":"HIGH"}]}}',
      "",
    ].join("\n");

    expect(parseAll(wire)).toEqual([
      { type: "thought", content: "Reasoning...", candidateIndex: 0 },
      { type: "text", content: "Hello!", candidateIndex: 0 },
      {
        type: "function_call",
        name: "get_weather",
        args: { city: "Lake Charles" },
        id: "fc_1",
        candidateIndex: 0,
      },
      {
        type: "function_call",
        name: "no_args",
        args: {},
        candidateIndex: 0,
      },
      { type: "finish", reason: "STOP", finishMessage: "Done", candidateIndex: 0 },
      {
        type: "usage",
        promptTokens: 20,
        candidatesTokens: 12,
        totalTokens: 40,
        thoughtsTokens: 8,
        cachedTokens: 5,
        toolUsePromptTokens: 3,
      },
      {
        type: "prompt_feedback",
        blockReason: "SAFETY",
        blockReasonMessage: "Blocked",
        safetyRatings: [{ category: "HARM_CATEGORY_HATE_SPEECH", probability: "HIGH" }],
      },
    ]);
  });

  it("handles missing optional fields, clamped usage numbers, empty promptFeedback, and errors", () => {
    const wire = [
      'data: {"candidates":[null,{"content":{"parts":[null,{"text":""},{"text":"hi"},{"functionCall":{"name":""}}]},"finishReason":"MAX_TOKENS"}]}',
      'data: {"usageMetadata":{"promptTokenCount":-10,"candidatesTokenCount":1e309}}',
      'data: {"promptFeedback":{}}',
      'data: {"candidates":[{"finishReason":"SAFETY"}]}',
      'data: {"usageMetadata":{}}',
      'data: {"promptFeedback":{"blockReason":"OTHER"}}',
      'data: {"promptFeedback":{"safetyRatings":[{"category":"OTHER"}]}}',
      'data: {"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}',
      'data: {"error":"plain error"}',
      'data: {"error":""}',
      'data: {"error":null}',
      'data: {"error":{"code":1e309}}',
      "",
    ].join("\n");

    expect(parseAll(wire)).toEqual([
      { type: "text", content: "hi" },
      { type: "finish", reason: "MAX_TOKENS" },
      { type: "usage", promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      { type: "finish", reason: "SAFETY" },
      { type: "usage", promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      { type: "prompt_feedback", blockReason: "OTHER" },
      { type: "prompt_feedback", safetyRatings: [{ category: "OTHER" }] },
      { type: "error", message: "Quota exceeded", code: 429, status: "RESOURCE_EXHAUSTED" },
      { type: "error", message: "plain error" },
      { type: "error" },
    ]);
  });

  it("reports invalid JSON and non-object JSON via onSkippedLine and ignores [DONE] / blanks", () => {
    const skipped: SkippedLine[] = [];
    const wire = [
      ": comment",
      "",
      "data: ",
      "data: [DONE]",
      "data: {not-json",
      "data: 42",
      'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}',
      "",
    ].join("\n");

    const events = parseAll(wire, skipped);
    expect(events).toEqual([{ type: "text", content: "ok" }]);
    expect(skipped.map((s) => s.reason)).toEqual(["invalid-json", "not-an-object"]);
  });

  it("survives 1-byte chunk splits, split multi-byte UTF-8, CRLF/CR, prototype keys, and maxLineLength", () => {
    const wire =
      'data: {"candidates":[{"content":{"parts":[{"text":"東京 🗼","thought":true}]}}]}\r\n' +
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"__proto__","args":{"constructor":"safe"}}}]}}]}\r' +
      'data: {"candidates":[{"content":{"parts":[{"text":"final"}]}}]}';
    const bytes = enc.encode(wire);
    const decoder = new TextDecoder();
    let buf = "";
    const events: GeminiSseEvent[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const r = parseGeminiSseChunk(bytes.subarray(i, i + 1), buf, decoder);
      buf = r.newBuf;
      events.push(...r.events);
    }
    events.push(...flushGeminiSse(buf, decoder));
    expect(events).toEqual([
      { type: "thought", content: "東京 🗼" },
      { type: "function_call", name: "__proto__", args: { constructor: "safe" } },
      { type: "text", content: "final" },
    ]);

    const skipped: SkippedLine[] = [];
    const huge = `data: {"candidates":[{"content":{"parts":[{"text":"${"a".repeat(2000)}"}]}}]}\n`;
    const r2 = parseGeminiSseChunk(enc.encode(huge), "", new TextDecoder(), {
      maxLineLength: 100,
      onSkippedLine: (s) => skipped.push(s),
    });
    expect(r2.events).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it("works end-to-end with iterateStream and createParserTransformStream", async () => {
    const wire =
      'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n' +
      'data: {"candidates":[{"content":{"parts":[{"text":"Gemini"}]},"finishReason":"STOP"}]}';
    const chunks = [enc.encode(wire.slice(0, 30)), enc.encode(wire.slice(30))];

    const iterEvents: GeminiSseEvent[] = [];
    for await (const e of iterateStream(chunks, geminiSseParser)) iterEvents.push(e);

    const rs = new ReadableStream<Uint8Array>({
      start(controller): void {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    const reader = rs.pipeThrough(createParserTransformStream(geminiSseParser)).getReader();
    const tsEvents: GeminiSseEvent[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      tsEvents.push(value);
    }

    expect(iterEvents).toEqual(tsEvents);
    expect(iterEvents).toEqual([
      { type: "text", content: "Hello " },
      { type: "text", content: "Gemini" },
      { type: "finish", reason: "STOP" },
    ]);
  });
});

/** Unit and adversarial tests for the OpenAI / xAI Responses API SSE parser. */
import { describe, expect, it } from "vitest";
import {
  createParserTransformStream,
  flushResponsesSse,
  iterateStream,
  parseResponsesSseChunk,
  parseResponsesSseLine,
  responsesSseParser,
  type ResponsesSseEvent,
  type SkippedLine,
} from "../src/index.js";

const enc = new TextEncoder();

function parseAll(wire: string, skipped?: SkippedLine[]): ResponsesSseEvent[] {
  const decoder = new TextDecoder();
  const opts = skipped ? { onSkippedLine: (s: SkippedLine): void => { skipped.push(s); } } : undefined;
  const { events, newBuf } = parseResponsesSseChunk(enc.encode(wire), "", decoder, opts);
  return [...events, ...flushResponsesSse(newBuf, decoder, opts)];
}

describe("parseResponsesSseChunk & parseResponsesSseLine", () => {
  it("parses lifecycle events and normalizes usage while preserving encrypted reasoning output", () => {
    const wire = [
      'event: response.created',
      'data: {"type":"response.created","sequence_number":0,"response":{"id":"resp_1","status":"in_progress"}}',
      'data: {"type":"response.queued","sequence_number":1,"response":{"id":"resp_1","status":"queued"}}',
      'data: {"type":"response.in_progress","sequence_number":2,"response":{"id":"resp_1","status":"in_progress"}}',
      'data: {"type":"response.completed","sequence_number":9,"response":{"id":"resp_1","status":"completed","output":[{"type":"reasoning","id":"rs_1","encrypted_content":"enc_blob_xyz"}],"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":40},"output_tokens":60,"output_tokens_details":{"reasoning_tokens":25},"total_tokens":160}}}',
      'data: {"type":"response.incomplete","response":{"id":"resp_2","status":"incomplete","usage":{"input_tokens":10,"output_tokens":5}}}',
      'data: {"type":"response.failed","response":{"id":"resp_3","status":"failed","usage":{"input_tokens":-5,"output_tokens":1e309}}}',
      'data: {"type":"response.completed","response":{"id":"resp_4","usage":{}}}',
      'data: {"type":"response.completed"}',
      "",
    ].join("\n");

    const events = parseAll(wire);
    expect(events).toHaveLength(8);
    expect(events[0]).toEqual({
      type: "response.created",
      sequence_number: 0,
      response: { id: "resp_1", status: "in_progress" },
    });
    expect(events[1]).toMatchObject({ type: "response.queued", sequence_number: 1 });
    expect(events[2]).toMatchObject({ type: "response.in_progress", sequence_number: 2 });
    expect(events[3]).toEqual({
      type: "response.completed",
      sequence_number: 9,
      response: {
        id: "resp_1",
        status: "completed",
        output: [{ type: "reasoning", id: "rs_1", encrypted_content: "enc_blob_xyz" }],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 40 },
          output_tokens: 60,
          output_tokens_details: { reasoning_tokens: 25 },
          total_tokens: 160,
        },
      },
      usage: {
        inputTokens: 100,
        outputTokens: 60,
        totalTokens: 160,
        cachedTokens: 40,
        reasoningTokens: 25,
      },
    });
    expect(events[4]).toMatchObject({
      type: "response.incomplete",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    expect(events[5]).toMatchObject({
      type: "response.failed",
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    });
    expect(events[6]).toMatchObject({ type: "response.completed", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } });
    expect(events[7]).toEqual({ type: "response.completed" });
  });

  it("parses text, refusal, output_item, content_part, function_call_arguments, and reasoning events", () => {
    const wire = [
      'data: {"type":"response.output_item.added","sequence_number":3,"output_index":0,"item":{"type":"message","id":"msg_1"}}',
      'data: {"type":"response.content_part.added","item_id":"msg_1","output_index":0,"content_index":0,"part":{"type":"output_text","text":""}}',
      'data: {"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":"Hello "}',
      'data: {"type":"response.output_text.done","item_id":"msg_1","output_index":0,"content_index":0,"text":"Hello world"}',
      'data: {"type":"response.content_part.done","item_id":"msg_1","output_index":0,"content_index":0,"part":{"type":"output_text","text":"Hello world"}}',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg_1","status":"completed"}}',
      'data: {"type":"response.refusal.delta","item_id":"msg_2","output_index":1,"content_index":0,"delta":"Cannot "}',
      'data: {"type":"response.refusal.done","item_id":"msg_2","output_index":1,"content_index":0,"refusal":"Cannot comply"}',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":2,"delta":"{\\"a\\":"}',
      'data: {"type":"response.function_call_arguments.done","item_id":"fc_1","output_index":2,"name":"lookup","arguments":"{\\"a\\":1}"}',
      'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":3,"summary_index":0,"delta":"Plan: "}',
      'data: {"type":"response.reasoning_summary_text.done","item_id":"rs_1","output_index":3,"summary_index":0,"text":"Plan: check"}',
      'data: {"type":"response.reasoning_text.delta","item_id":"rs_1","output_index":3,"content_index":0,"delta":"raw thought"}',
      'data: {"type":"response.reasoning_text.done","item_id":"rs_1","output_index":3,"content_index":0,"text":"raw thought"}',
      "",
    ].join("\n");

    const events = parseAll(wire);
    expect(events).toEqual([
      {
        type: "response.output_item.added",
        sequence_number: 3,
        output_index: 0,
        item: { type: "message", id: "msg_1" },
      },
      {
        type: "response.content_part.added",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "" },
      },
      {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        delta: "Hello ",
      },
      {
        type: "response.output_text.done",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        text: "Hello world",
      },
      {
        type: "response.content_part.done",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "Hello world" },
      },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: { type: "message", id: "msg_1", status: "completed" },
      },
      {
        type: "response.refusal.delta",
        item_id: "msg_2",
        output_index: 1,
        content_index: 0,
        delta: "Cannot ",
      },
      {
        type: "response.refusal.done",
        item_id: "msg_2",
        output_index: 1,
        content_index: 0,
        refusal: "Cannot comply",
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "fc_1",
        output_index: 2,
        delta: '{"a":',
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc_1",
        output_index: 2,
        name: "lookup",
        arguments: '{"a":1}',
      },
      {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        output_index: 3,
        summary_index: 0,
        delta: "Plan: ",
      },
      {
        type: "response.reasoning_summary_text.done",
        item_id: "rs_1",
        output_index: 3,
        summary_index: 0,
        text: "Plan: check",
      },
      {
        type: "response.reasoning_text.delta",
        item_id: "rs_1",
        output_index: 3,
        content_index: 0,
        delta: "raw thought",
      },
      {
        type: "response.reasoning_text.done",
        item_id: "rs_1",
        output_index: 3,
        content_index: 0,
        text: "raw thought",
      },
    ]);
  });

  it("handles missing or malformed optional fields on known event types cleanly", () => {
    const minimalLines = [
      'data: {"type":"response.output_text.delta"}',
      'data: {"type":"response.output_text.done"}',
      'data: {"type":"response.refusal.delta"}',
      'data: {"type":"response.refusal.done"}',
      'data: {"type":"response.output_item.added"}',
      'data: {"type":"response.output_item.done"}',
      'data: {"type":"response.content_part.added"}',
      'data: {"type":"response.content_part.done"}',
      'data: {"type":"response.function_call_arguments.delta"}',
      'data: {"type":"response.function_call_arguments.done"}',
      'data: {"type":"response.reasoning_summary_text.delta"}',
      'data: {"type":"response.reasoning_summary_text.done"}',
      'data: {"type":"response.reasoning_text.delta"}',
      'data: {"type":"response.reasoning_text.done"}',
    ];
    const events = parseAll(minimalLines.join("\n") + "\n");
    expect(events).toHaveLength(minimalLines.length);
    expect(events[0]).toEqual({ type: "response.output_text.delta", delta: "" });
    expect(events[9]).toEqual({ type: "response.function_call_arguments.done", arguments: "" });
    expect(events[10]).toEqual({ type: "response.reasoning_summary_text.delta", delta: "" });
    expect(events[11]).toEqual({ type: "response.reasoning_summary_text.done", text: "" });
  });

  it("parses flat and nested error events", () => {
    const wire = [
      'data: {"type":"error","code":"rate_limit","message":"Slow down","param":null,"sequence_number":5}',
      'data: {"type":"error","error":{"type":"server_error","code":500,"message":"Boom","param":"input"}}',
      'data: {"type":"error","code":1e309}',
      "",
    ].join("\n");

    expect(parseAll(wire)).toEqual([
      { type: "error", sequence_number: 5, message: "Slow down", code: "rate_limit", param: null },
      { type: "error", message: "Boom", code: 500, param: "input", errorType: "server_error" },
      { type: "error" },
    ]);
  });

  it("preserves unknown semantic event types as typed unknown passthrough (including prototype keys)", () => {
    const wire = [
      'data: {"type":"response.web_search_call.in_progress","sequence_number":7,"item_id":"ws_1"}',
      'data: {"type":"constructor","x":1}',
      'data: {"type":"__proto__","polluted":true}',
      "",
    ].join("\n");

    const events = parseAll(wire);
    expect(events).toEqual([
      {
        type: "unknown",
        eventType: "response.web_search_call.in_progress",
        sequence_number: 7,
        raw: { type: "response.web_search_call.in_progress", sequence_number: 7, item_id: "ws_1" },
      },
      {
        type: "unknown",
        eventType: "constructor",
        raw: { type: "constructor", x: 1 },
      },
      {
        type: "unknown",
        eventType: "__proto__",
        raw: JSON.parse('{"type":"__proto__","polluted":true}') as Record<string, unknown>,
      },
    ]);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("reports skipped lines and ignores comments, event lines, blanks, and [DONE]", () => {
    const skipped: SkippedLine[] = [];
    const wire = [
      ": keep-alive",
      "event: response.output_text.delta",
      "",
      "data: ",
      "data: [DONE]",
      "data: {broken",
      "data: [1,2,3]",
      'data: {"no_type":true}',
      'data: {"type":""}',
      'data: {"type":"response.output_text.delta","delta":"ok"}',
      "",
    ].join("\n");

    const events = parseAll(wire, skipped);
    expect(events).toEqual([{ type: "response.output_text.delta", delta: "ok" }]);
    expect(skipped.map((s) => s.reason)).toEqual([
      "invalid-json",
      "not-an-object",
      "missing-type",
      "missing-type",
    ]);
    expect(parseResponsesSseLine("event: ping")).toBeNull();
  });

  it("handles 1-byte splits, UTF-8 multi-byte boundaries, CRLF, lone CR, and maxLineLength", () => {
    const wire =
      'data: {"type":"response.output_text.delta","delta":"こんにちは 🚀"}\r\n' +
      'data: {"type":"response.output_text.delta","delta":"lone-cr"}\r' +
      'data: {"type":"response.output_text.delta","delta":"tail"}';
    const bytes = enc.encode(wire);
    const decoder = new TextDecoder();
    let buf = "";
    const events: ResponsesSseEvent[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const res = parseResponsesSseChunk(bytes.subarray(i, i + 1), buf, decoder);
      buf = res.newBuf;
      events.push(...res.events);
    }
    events.push(...flushResponsesSse(buf, decoder));
    expect(events).toEqual([
      { type: "response.output_text.delta", delta: "こんにちは 🚀" },
      { type: "response.output_text.delta", delta: "lone-cr" },
      { type: "response.output_text.delta", delta: "tail" },
    ]);

    // Line-too-long protection
    const skipped: SkippedLine[] = [];
    const huge = `data: {"type":"response.output_text.delta","delta":"${"x".repeat(2000)}"}\n`;
    const d2 = new TextDecoder();
    const r = parseResponsesSseChunk(enc.encode(huge), "", d2, {
      maxLineLength: 100,
      onSkippedLine: (s) => skipped.push(s),
    });
    expect(r.events).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["line-too-long"]);
  });

  it("works end-to-end with iterateStream and createParserTransformStream", async () => {
    const wire =
      'data: {"type":"response.output_text.delta","delta":"Stream "}\n\n' +
      'data: {"type":"response.output_text.delta","delta":"works"}\n\n' +
      'data: {"type":"response.completed","response":{"id":"r1","usage":{"input_tokens":5,"output_tokens":2,"total_tokens":7}}}';
    const chunks = [enc.encode(wire.slice(0, 40)), enc.encode(wire.slice(40))];

    const iterEvents: ResponsesSseEvent[] = [];
    for await (const e of iterateStream(chunks, responsesSseParser)) iterEvents.push(e);

    const rs = new ReadableStream<Uint8Array>({
      start(controller): void {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    const reader = rs.pipeThrough(createParserTransformStream(responsesSseParser)).getReader();
    const tsEvents: ResponsesSseEvent[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      tsEvents.push(value);
    }

    expect(iterEvents).toEqual(tsEvents);
    expect(iterEvents).toHaveLength(3);
  });
});

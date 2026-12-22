/**
 * Smoke scenario for sovereign-llm-stream-parsers, run against the installed package.
 *
 * Streams realistic OpenAI and Anthropic SSE transcripts through the public
 * API: over a real HTTP connection with `fetch` (the README's read loop), and
 * re-chunked at every byte offset, with CRLF line endings, keep-alive
 * comments, multi-byte text, parallel tool calls and a missing final newline.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  accumulateToolCallDelta,
  anthropicSseParser,
  createParserTransformStream,
  iterateStream,
  openAiSseParser,
  parsePartialJson,
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
} from "sovereign-llm-stream-parsers";

const enc = new TextEncoder();

/**
 * The `model` field of the canned payloads below. It is a label inside replayed data, never sent to a provider, so it
 * is not a real model id: a real id here goes stale (claude-sonnet-4-20250514 was retired on 2026-06-15) and reads as
 * a model to call.
 */
const FIXTURE_MODEL = "smoke-fixture-model";

/** One OpenAI chat.completion.chunk line, with the fields real servers send. */
function openAiChunk(delta, extra = {}) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-smoke",
    object: "chat.completion.chunk",
    created: 1764979200,
    model: FIXTURE_MODEL,
    system_fingerprint: "fp_smoke",
    choices: delta === null ? [] : [{ index: 0, delta, logprobs: null, finish_reason: extra.finish ?? null }],
    usage: extra.usage ?? null,
  })}\n\n`;
}

const OPENAI_TEXT = [
  openAiChunk({ role: "assistant", content: "", refusal: null }),
  openAiChunk({ content: "Héllo" }),
  ": keep-alive\n\n",
  openAiChunk({ content: " wörld 👋🏽" }),
  openAiChunk({ content: " — 你好" }),
  openAiChunk({}, { finish: "stop" }),
  openAiChunk(null, {
    usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19, prompt_tokens_details: { cached_tokens: 4 } },
  }),
  "data: [DONE]\n\n",
].join("");

const OPENAI_TOOLS = [
  openAiChunk({
    role: "assistant",
    content: null,
    tool_calls: [{ index: 0, id: "call_weather", type: "function", function: { name: "get_weather", arguments: "" } }],
  }),
  openAiChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }),
  openAiChunk({
    tool_calls: [{ index: 1, id: "call_time", type: "function", function: { name: "get_time", arguments: "" } }],
  }),
  openAiChunk({ tool_calls: [{ index: 1, function: { arguments: '{"tz":"America/Chicago"}' } }] }),
  openAiChunk({ tool_calls: [{ index: 0, function: { arguments: '"São Paulo"}' } }] }),
  openAiChunk({}, { finish: "tool_calls" }),
  "data: [DONE]\n\n",
].join("");

/** One Anthropic event, framed as the API frames it (`event:` then `data:`). */
function anthropicEvent(data) {
  return `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
}

const ANTHROPIC = [
  anthropicEvent({
    type: "message_start",
    message: {
      id: "msg_smoke",
      type: "message",
      role: "assistant",
      content: [],
      model: FIXTURE_MODEL,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 25, cache_read_input_tokens: 0, output_tokens: 1 },
    },
  }),
  anthropicEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  anthropicEvent({ type: "ping" }),
  anthropicEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking the " } }),
  anthropicEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "weather ☀️." } }),
  anthropicEvent({ type: "content_block_stop", index: 0 }),
  anthropicEvent({
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id: "toolu_smoke", name: "get_weather", input: {} },
  }),
  anthropicEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "" } }),
  anthropicEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"city": "Zür' } }),
  anthropicEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'ich"}' } }),
  anthropicEvent({ type: "content_block_stop", index: 1 }),
  anthropicEvent({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 42 } }),
  anthropicEvent({ type: "message_stop" }),
].join("");

const ANTHROPIC_ERROR = anthropicEvent({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });

/** Run byte chunks through a parse/flush pair, the way the README read loop does. */
function collect(chunks, parse, flush, options) {
  const decoder = new TextDecoder();
  let buf = "";
  const events = [];
  for (const chunk of chunks) {
    const result = parse(chunk, buf, decoder, options);
    buf = result.newBuf;
    events.push(...result.events);
  }
  events.push(...flush(buf, decoder, options));
  return events;
}

/** Split `bytes` into pieces at the given offsets. */
function splitAt(bytes, offsets) {
  const pieces = [];
  let start = 0;
  for (const offset of offsets) {
    pieces.push(bytes.slice(start, offset));
    start = offset;
  }
  pieces.push(bytes.slice(start));
  return pieces;
}

/** Every way to cut `bytes` once, plus one byte at a time. */
function chunkings(bytes) {
  const all = [[bytes], [...bytes].map((b) => Uint8Array.of(b))];
  for (let i = 1; i < bytes.length; i++) all.push(splitAt(bytes, [i]));
  return all;
}

function openAiSummary(events) {
  const text = events.filter((e) => e.type === "text").map((e) => e.content).join("");
  const calls = new Map();
  for (const e of events) if (e.type === "tool_call") accumulateToolCallDelta(calls, e);
  return {
    text,
    calls: [...calls.values()].map((c) => ({ ...c, arguments: JSON.parse(c.arguments) })),
    usage: events.filter((e) => e.type === "usage"),
    done: events.filter((e) => e.type === "done").length,
  };
}

function anthropicSummary(events) {
  const text = [];
  const toolJson = new Map();
  for (const e of events) {
    if (e.type !== "content_block_delta") continue;
    if (e.delta.type === "text_delta") text.push(e.delta.text);
    if (e.delta.type === "input_json_delta") toolJson.set(e.index, (toolJson.get(e.index) ?? "") + e.delta.partial_json);
  }
  return { text: text.join(""), tools: [...toolJson.values()].map((json) => JSON.parse(json)), types: events.map((e) => e.type) };
}

const EXPECTED_OPENAI_TEXT = {
  text: "Héllo wörld 👋🏽 — 你好",
  calls: [],
  usage: [{ type: "usage", promptTokens: 12, completionTokens: 7, cachedTokens: 4 }],
  done: 1,
};
const EXPECTED_OPENAI_TOOLS = {
  text: "",
  calls: [
    { id: "call_weather", name: "get_weather", arguments: { city: "São Paulo" } },
    { id: "call_time", name: "get_time", arguments: { tz: "America/Chicago" } },
  ],
  usage: [],
  done: 1,
};
const EXPECTED_ANTHROPIC = {
  text: "Checking the weather ☀️.",
  tools: [{ city: "Zürich" }],
  types: [
    "message_start",
    "content_block_start",
    "ping",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "content_block_start",
    "content_block_delta",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ],
};

const checks = [];
function check(name, fn) {
  checks.push([name, fn]);
}

check("OpenAI text stream, every chunking (LF and CRLF)", () => {
  for (const body of [OPENAI_TEXT, OPENAI_TEXT.replaceAll("\n", "\r\n")]) {
    for (const chunks of chunkings(enc.encode(body))) {
      assert.deepEqual(openAiSummary(collect(chunks, parseOpenAiSseChunk, flushOpenAiSse)), EXPECTED_OPENAI_TEXT);
    }
  }
});

check("OpenAI parallel tool calls, every chunking", () => {
  for (const chunks of chunkings(enc.encode(OPENAI_TOOLS))) {
    assert.deepEqual(openAiSummary(collect(chunks, parseOpenAiSseChunk, flushOpenAiSse)), EXPECTED_OPENAI_TOOLS);
  }
});

check("Anthropic stream with ping and tool use, every chunking (LF and CRLF)", () => {
  for (const body of [ANTHROPIC, ANTHROPIC.replaceAll("\n", "\r\n")]) {
    for (const chunks of chunkings(enc.encode(body))) {
      assert.deepEqual(anthropicSummary(collect(chunks, parseAnthropicSseChunk, flushAnthropicSse)), EXPECTED_ANTHROPIC);
    }
  }
});

check("Anthropic error event is surfaced", () => {
  const events = collect([enc.encode(ANTHROPIC_ERROR)], parseAnthropicSseChunk, flushAnthropicSse);
  assert.deepEqual(events, [{ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]);
});

check("final line without a trailing newline is recovered by flush", () => {
  const body = OPENAI_TEXT.replace(/\n+$/, "");
  const events = collect([enc.encode(body)], parseOpenAiSseChunk, flushOpenAiSse);
  assert.equal(openAiSummary(events).done, 1);
});

check("malformed lines are skipped and reported, the stream continues", () => {
  const skipped = [];
  const body = `data: {"choices":[{"delta":{"content":"a"}}]}\ndata: {not json\ndata: [1,2]\ndata: {"choices":[{"delta":{"content":"b"}}]}\n`;
  const events = collect([enc.encode(body)], parseOpenAiSseChunk, flushOpenAiSse, {
    onSkippedLine: (s) => skipped.push(s.reason),
  });
  assert.equal(openAiSummary(events).text, "ab");
  assert.deepEqual(skipped, ["invalid-json", "not-an-object"]);
});

check("hostile numbers are sanitized, and a bad tool call index is skipped and reported", () => {
  const skipped = [];
  const body = [
    'data: {"usage":{"prompt_tokens":-7,"completion_tokens":1e309}}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":-1,"id":"bad"},{"index":0,"id":"ok","function":{"name":"f","arguments":"{}"}}]}}]}',
    "",
  ].join("\n");
  const events = collect([enc.encode(body)], parseOpenAiSseChunk, flushOpenAiSse, { onSkippedLine: (s) => skipped.push(s.reason) });
  assert.deepEqual(events.filter((e) => e.type === "usage"), [{ type: "usage", promptTokens: 0, completionTokens: 0 }]);
  assert.deepEqual(openAiSummary(events).calls, [{ id: "ok", name: "f", arguments: {} }]);
  assert.deepEqual(skipped, ["invalid-tool-call-index"]);
});

check("a mid-stream error payload becomes an error event, at every chunking", () => {
  const body = [
    'data: {"choices":[{"delta":{"content":"par"}}]}',
    'data: {"error":{"message":"The server had an error","type":"server_error","code":null}}',
    "",
  ].join("\n");
  for (const chunks of chunkings(enc.encode(body))) {
    assert.deepEqual(collect(chunks, parseOpenAiSseChunk, flushOpenAiSse), [
      { type: "text", content: "par" },
      { type: "error", message: "The server had an error", errorType: "server_error" },
    ]);
  }
});

check("finish reasons are reported for text and tool call streams, at every chunking", () => {
  for (const [body, reason] of [[OPENAI_TEXT, "stop"], [OPENAI_TOOLS, "tool_calls"]]) {
    for (const chunks of chunkings(enc.encode(body))) {
      const events = collect(chunks, parseOpenAiSseChunk, flushOpenAiSse);
      assert.deepEqual(events.filter((e) => e.type === "finish"), [{ type: "finish", reason }]);
    }
  }
});

check("an over-long line is dropped and reported once, and its tail is never parsed, at every chunking", () => {
  const forged = '{"choices":[{"delta":{"content":"FORGED"}}]}';
  const body = [
    'data: {"choices":[{"delta":{"content":"a"}}]}',
    `data: ${"x".repeat(150)}data: ${forged}`,
    'data: {"choices":[{"delta":{"content":"b"}}]}',
    "",
  ].join("\n");
  for (const chunks of chunkings(enc.encode(body))) {
    const skipped = [];
    const events = collect(chunks, parseOpenAiSseChunk, flushOpenAiSse, {
      maxLineLength: 100,
      onSkippedLine: (s) => skipped.push(s.reason),
    });
    assert.equal(openAiSummary(events).text, "ab");
    assert.deepEqual(skipped, ["line-too-long"]);
  }
});

/** Serve `body` as an SSE response, written in small uneven pieces with pauses. */
async function withSseServer(body, fn) {
  const bytes = Buffer.from(body, "utf8");
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    let offset = 0;
    const sizes = [1, 7, 3, 64, 2, 13];
    let i = 0;
    const tick = () => {
      if (offset >= bytes.length) return void res.end();
      const size = sizes[i++ % sizes.length];
      res.write(bytes.subarray(offset, offset + size));
      offset += size;
      setTimeout(tick, 0);
    };
    tick();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.close();
  }
}

/** The README's OpenAI read loop, verbatim apart from the URL. */
async function readmeOpenAiLoop(url) {
  const res = await fetch(url, { method: "POST" });
  const decoder = new TextDecoder();
  let buf = "";
  const events = [];
  for await (const chunk of res.body) {
    const { events: batch, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
    buf = newBuf;
    events.push(...batch);
  }
  events.push(...flushOpenAiSse(buf, decoder));
  return events;
}

/** The README's Anthropic read loop, verbatim apart from the URL. */
async function readmeAnthropicLoop(url) {
  const res = await fetch(url, { method: "POST" });
  const decoder = new TextDecoder();
  let buf = "";
  const events = [];
  for await (const chunk of res.body) {
    const { events: batch, newBuf } = parseAnthropicSseChunk(chunk, buf, decoder);
    buf = newBuf;
    events.push(...batch);
  }
  events.push(...flushAnthropicSse(buf, decoder));
  return events;
}

// Stream adapters and parsePartialJson, from the installed copy, over real HTTP.
async function adapterChecks() {
  await withSseServer(OPENAI_TOOLS, async (url) => {
    const res = await fetch(url, { method: "POST" });
    const calls = new Map();
    const partials = [];
    for await (const event of iterateStream(res.body, openAiSseParser)) {
      if (event.type === "tool_call") {
        const call = accumulateToolCallDelta(calls, event);
        // Empty arguments (a call that has only announced its id) are not JSON yet, and parsePartialJson says so.
        if (call.arguments !== "") partials.push(parsePartialJson(call.arguments));
      }
    }
    const rebuilt = [...calls.values()].map((c) => ({ id: c.id, name: c.name, arguments: JSON.parse(c.arguments) }));
    assert.deepEqual(rebuilt, EXPECTED_OPENAI_TOOLS.calls);
    // Every prefix-so-far parsed without throwing, and the last snapshot of each call is complete.
    assert.ok(partials.every((p) => p.ok));
    assert.ok(partials.some((p) => p.ok && !p.complete));
  });
  console.log("ok   iterateStream over real HTTP, with parsePartialJson on tool-call arguments as they arrive");

  await withSseServer(ANTHROPIC, async (url) => {
    const res = await fetch(url, { method: "POST" });
    const events = [];
    const reader = res.body.pipeThrough(createParserTransformStream(anthropicSseParser)).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      events.push(value);
    }
    assert.deepEqual(anthropicSummary(events), EXPECTED_ANTHROPIC);
  });
  console.log("ok   createParserTransformStream over real HTTP (Anthropic)");

  await withSseServer(OPENAI_TEXT, async (url) => {
    const res = await fetch(url, { method: "POST" });
    let seen = 0;
    for await (const _event of iterateStream(res.body, openAiSseParser)) {
      seen++;
      break;
    }
    assert.equal(seen, 1);
    assert.equal(res.body.locked, false);
  });
  console.log("ok   iterateStream releases the response body reader after an early break");

  assert.deepEqual(parsePartialJson('{"city":"S'), { ok: true, value: { city: "S" }, complete: false });
  assert.deepEqual(parsePartialJson("[".repeat(10000)), { ok: false });
  assert.deepEqual(parsePartialJson('{"__proto__":{"x":1}}'), { ok: true, value: JSON.parse('{"__proto__":{"x":1}}'), complete: true });
  assert.equal({}.x, undefined);
  console.log("ok   parsePartialJson: partial value, deep nesting rejected, __proto__ kept as an own property");
}

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n${String(err?.stack ?? err)}`);
  }
}
for (const [name, body, loop, summary, expected] of [
  ["README OpenAI loop over real HTTP (fetch)", OPENAI_TEXT, readmeOpenAiLoop, openAiSummary, EXPECTED_OPENAI_TEXT],
  ["README OpenAI loop over real HTTP, tool calls", OPENAI_TOOLS, readmeOpenAiLoop, openAiSummary, EXPECTED_OPENAI_TOOLS],
  ["README Anthropic loop over real HTTP (fetch)", ANTHROPIC, readmeAnthropicLoop, anthropicSummary, EXPECTED_ANTHROPIC],
]) {
  try {
    assert.deepEqual(summary(await withSseServer(body, loop)), expected);
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n${String(err?.stack ?? err)}`);
  }
}
try {
  await adapterChecks();
} catch (err) {
  failed++;
  console.log("FAIL stream adapters and parsePartialJson\n" + String(err?.stack ?? err));
}
// The feedback command, run from the installed copy: it must print a pre-filled link and send nothing.
try {
  const bin = join(process.cwd(), "node_modules", "sovereign-llm-stream-parsers", "dist", "feedbackBin.js");
  const out = execFileSync(process.execPath, [bin, "feedback", "--bug", "--title", "Smoke", "--message", "Smoke test report", "--no-open"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(out, /https:\/\/github\.com\/ShatteredSovereign\/sovereign-llm-stream-parsers\/issues\/new\?template=bug_report\.yml&title=Smoke/);
  assert.match(out, /nothing has been sent/);
  console.log("ok   feedback command prints a pre-filled issue link");
} catch (err) {
  failed++;
  console.log(`FAIL feedback command\n${String(err?.stack ?? err)}`);
}
if (failed > 0) {
  console.error(`${String(failed)} smoke check(s) failed`);
  process.exit(1);
}

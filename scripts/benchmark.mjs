#!/usr/bin/env node
/**
 * Stream stress benchmark for sovereign-llm-stream-parsers.
 *
 * Feeds seeded, synthetic OpenAI-style and Anthropic-style SSE streams through
 * the parsers under the conditions that break hand-written stream code, and
 * through two deliberately naive baselines for comparison. Every number it
 * prints comes from the run itself; nothing is typed in.
 *
 * Usage (build first: npm run build):
 *   node --expose-gc scripts/benchmark.mjs                run everything, print a summary
 *   node --expose-gc scripts/benchmark.mjs --out DIR      also write DIR/results.json and DIR/report.md
 *   node scripts/benchmark.mjs --check                    correctness only, exit 1 if the library fails any case
 *   node scripts/benchmark.mjs --lib PATH_TO_index.js     benchmark another build (for example an older npm version)
 *   node scripts/benchmark.mjs --baseline results.json    add a before/after column from an earlier results file
 *   node scripts/benchmark.mjs --label TEXT               name this build in the report (default: package@version)
 *
 * Correctness counts are deterministic (fixed seeds). Throughput and memory depend on the machine.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const libPath = path.resolve(option("--lib") ?? path.join(here, "..", "dist", "index.js"));
const lib = await import(pathToFileURL(libPath).href);
const CHECK = flag("--check");
const enc = new TextEncoder();

// ---------------------------------------------------------------- seeded random

/** Small deterministic generator, so every run builds the same streams. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

// ---------------------------------------------------------------- stream generator

const MIXED_POOL = [
  "Hello", " world", ",", " the", " quick", "日本語", "中文字符", "한국어", "🚀", "\u{1F469}\u200D\u{1F4BB}", "\u{1F3F3}\uFE0F\u200D\u{1F308}", "é", "ñ", " naïve",
  "\n", '"quoted"', "\\", "\t", "€", "𝒳", "<tag>", '{"json": [1,2]}', "data: not a field", "\r",
];
const UNICODE_POOL = ["日本語", "中文字符", "한국어", "🚀", "\u{1F469}\u200D\u{1F4BB}", "\u{1F3F3}\uFE0F\u200D\u{1F308}", "€", "𝒳", "😀😃😄", "ありがとう", "العربية", "ह"];
const NAMES = ["get_weather", "search_docs", "run_sql", "create_ticket", "send_email"];

/** Split a string into code points so a fragment never cuts a surrogate pair. */
const codePoints = (s) => Array.from(s);

function fragmentsOf(rng, text) {
  const cps = codePoints(text);
  const out = [];
  for (let i = 0; i < cps.length; ) {
    const n = randInt(rng, 1, 12);
    out.push(cps.slice(i, i + n).join(""));
    i += n;
  }
  return out;
}

function toolPlan(rng, nTools, pool) {
  const tools = [];
  for (let k = 0; k < nTools; k++) {
    const argsObj = { city: pick(rng, pool), n: randInt(rng, 1, 999), tags: [pick(rng, pool), pick(rng, pool)], note: pick(rng, pool) + pick(rng, pool) };
    tools.push({ id: "call_" + String(randInt(rng, 1e6, 9e6)), name: pick(rng, NAMES), frags: fragmentsOf(rng, JSON.stringify(argsObj)) });
  }
  return tools;
}

function openAiEvents(rng, plan) {
  const chunk = (delta, finish = null) => ({ id: "chatcmpl-bench", object: "chat.completion.chunk", created: 1, model: "bench", choices: [{ index: 0, delta, finish_reason: finish }] });
  const events = [{ obj: chunk({ role: "assistant", content: "" }), meta: {} }];
  for (const t of plan.texts) events.push({ obj: chunk({ content: t }), meta: { text: t } });
  const left = plan.tools.map((t) => ({ ...t, i: -1 }));
  left.forEach((t, index) => {
    t.index = index;
  });
  while (left.some((t) => t.i < t.frags.length)) {
    const live = left.filter((t) => t.i < t.frags.length);
    const t = plan.interleave ? pick(rng, live) : live[0];
    if (t.i === -1) {
      events.push({ obj: chunk({ tool_calls: [{ index: t.index, id: t.id, type: "function", function: { name: t.name, arguments: "" } }] }), meta: { tool: { index: t.index, id: t.id, name: t.name, frag: "" } } });
    } else {
      const frag = t.frags[t.i];
      events.push({ obj: chunk({ tool_calls: [{ index: t.index, function: { arguments: frag } }] }), meta: { tool: { index: t.index, frag } } });
    }
    t.i++;
  }
  events.push({ obj: chunk({}, plan.finish), meta: { finish: plan.finish } });
  events.push({ obj: { id: "chatcmpl-bench", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 12, completion_tokens: plan.texts.length } }, meta: {} });
  events.push({ raw: "[DONE]", meta: { done: true } });
  return events;
}

function anthropicEvents(rng, plan) {
  const ev = (obj, meta = {}) => ({ obj, meta, eventName: obj.type });
  const events = [ev({ type: "message_start", message: { id: "msg_bench", usage: { input_tokens: 12, output_tokens: 1 } } })];
  events.push(ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
  plan.texts.forEach((t, i) => {
    events.push(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } }, { text: t }));
    if (i % 7 === 3) events.push(ev({ type: "ping" }));
  });
  events.push(ev({ type: "content_block_stop", index: 0 }));
  plan.tools.forEach((t, k) => {
    const index = k + 1;
    events.push(ev({ type: "content_block_start", index, content_block: { type: "tool_use", id: t.id, name: t.name, input: {} } }, { tool: { index, id: t.id, name: t.name, frag: "" } }));
    for (const frag of t.frags) events.push(ev({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: frag } }, { tool: { index, frag } }));
    events.push(ev({ type: "content_block_stop", index }));
  });
  events.push(ev({ type: "message_delta", delta: { stop_reason: plan.finish }, usage: { output_tokens: plan.texts.length } }, { finish: plan.finish }));
  events.push(ev({ type: "message_stop" }, { done: true }));
  return events;
}


function responsesEvents(rng, plan) {
  const ev = (obj, meta = {}) => ({ obj, meta, eventName: obj.type });
  const events = [ev({ type: "response.created", sequence_number: 0, response: { id: "resp_bench", status: "in_progress" } })];
  for (const t of plan.texts) {
    events.push(ev({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: t }, { text: t }));
  }
  const left = plan.tools.map((t, k) => ({ ...t, i: -1, index: k + 1, itemId: "fc_" + String(k + 1) }));
  while (left.some((t) => t.i < t.frags.length)) {
    const live = left.filter((t) => t.i < t.frags.length);
    const t = plan.interleave ? pick(rng, live) : live[0];
    if (t.i === -1) {
      events.push(ev({ type: "response.output_item.added", output_index: t.index, item: { type: "function_call", id: t.itemId, call_id: t.id, name: t.name, arguments: "" } }, { tool: { index: t.index, id: t.id, name: t.name, frag: "" } }));
    } else {
      const frag = t.frags[t.i];
      events.push(ev({ type: "response.function_call_arguments.delta", item_id: t.itemId, output_index: t.index, delta: frag }, { tool: { index: t.index, frag } }));
    }
    t.i++;
  }
  for (const t of left) {
    events.push(ev({ type: "response.output_item.done", output_index: t.index, item: { type: "function_call", id: t.itemId, call_id: t.id, name: t.name, arguments: t.frags.join("") } }));
  }
  events.push(ev({ type: "response.completed", response: { id: "resp_bench", status: "completed", usage: { input_tokens: 12, output_tokens: plan.texts.length, total_tokens: 12 + plan.texts.length } } }, { finish: "completed", done: true }));
  return events;
}

function geminiEvents(_rng, plan) {
  const ev = (obj, meta = {}) => ({ obj, meta });
  const events = [];
  for (const t of plan.texts) {
    events.push(ev({ candidates: [{ index: 0, content: { role: "model", parts: [{ text: t }] } }] }, { text: t }));
  }
  plan.tools.forEach((t, k) => {
    const fullArgs = t.frags.join("");
    events.push(ev({ candidates: [{ index: 0, content: { role: "model", parts: [{ functionCall: { id: t.id, name: t.name, args: JSON.parse(fullArgs) } }] } }] }, { tool: { index: k, id: t.id, name: t.name, frag: fullArgs } }));
  });
  events.push(ev({ candidates: [{ index: 0, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: plan.texts.length, totalTokenCount: 12 + plan.texts.length } }, { finish: "STOP" }));
  return events;
}

/** Build one stream description: its events and what a correct parser must recover. */
function genStream(rng, provider, opts = {}) {
  const pool = opts.unicodeOnly ? UNICODE_POOL : MIXED_POOL;
  const nText = opts.nText ?? randInt(rng, 12, 40);
  const nTools = opts.nTools ?? randInt(rng, 0, 2);
  const texts = Array.from({ length: nText }, () => pick(rng, pool));
  const tools = toolPlan(rng, nTools, pool);
  const finishOpenAi = nTools > 0 ? "tool_calls" : "stop";
  const finishAnthropic = nTools > 0 ? "tool_use" : "end_turn";
  const plan = { texts, tools, interleave: nTools > 1 && rng() < 0.5, finish: provider === "openai" ? finishOpenAi : finishAnthropic };
  const events = provider === "openai" ? openAiEvents(rng, plan) : provider === "anthropic" ? anthropicEvents(rng, plan) : provider === "responses" ? responsesEvents(rng, plan) : geminiEvents(rng, plan);
  return { provider, events };
}

/** What a correct parser recovers from the events whose index is not in skip. */
function truthOf(events, skip = new Set()) {
  const t = { text: "", tools: new Map(), finish: null, done: false };
  events.forEach((e, i) => {
    if (skip.has(i)) return;
    const m = e.meta;
    if (m.text) t.text += m.text;
    if (m.finish) t.finish = m.finish;
    if (m.done) t.done = true;
    if (m.tool) {
      const cur = t.tools.get(m.tool.index) ?? { id: "", name: "", arguments: "" };
      if (m.tool.id) cur.id = m.tool.id;
      if (m.tool.name) cur.name = m.tool.name;
      cur.arguments += m.tool.frag;
      t.tools.set(m.tool.index, cur);
    }
  });
  return normalize(t);
}

function normalize(t) {
  const tools = [...t.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  return JSON.stringify({ text: t.text, tools, finish: t.finish, done: t.done });
}

/** Serialize events with the given line ending. Returns the bytes and where each line ends. */
function serialize(events, eol = "\n", corrupt = new Set()) {
  let text = "";
  let bytes = 0;
  const marks = [];
  events.forEach((e, i) => {
    let payload = e.raw ?? JSON.stringify(e.obj);
    if (corrupt.has(i)) payload = payload.slice(0, Math.max(2, Math.floor(payload.length * 0.6)));
    const head = e.eventName ? "event: " + e.eventName + eol : "";
    const line = head + "data: " + payload;
    const block = line + eol + eol;
    marks.push({ lineEnd: bytes + enc.encode(line).length, firstEol: bytes + enc.encode(line + eol).length, blockEnd: bytes + enc.encode(block).length });
    text += block;
    bytes += enc.encode(block).length;
  });
  return { bytes: enc.encode(text), marks };
}

// ---------------------------------------------------------------- chunking

const whole = (b) => [b];
const fixed = (b, n) => {
  const out = [];
  for (let i = 0; i < b.length; i += n) out.push(b.subarray(i, i + n));
  return out;
};
const randomCuts = (b, rng, max) => {
  const out = [];
  for (let i = 0; i < b.length; ) {
    const n = randInt(rng, 1, max);
    out.push(b.subarray(i, i + n));
    i += n;
  }
  return out;
};
const twoWay = (b, k) => [b.subarray(0, k), b.subarray(k)];

// ---------------------------------------------------------------- implementations under test

function foldOpenAiTool(state, tc) {
  const cur = state.tools.get(tc.index) ?? { id: "", name: "", arguments: "" };
  if (tc.id) cur.id = tc.id;
  if (tc.function?.name) cur.name = tc.function.name;
  if (tc.function?.arguments) cur.arguments += tc.function.arguments;
  state.tools.set(tc.index, cur);
}

function foldOpenAi(state, obj) {
  const choice = obj.choices?.[0];
  const delta = choice?.delta;
  if (typeof delta?.content === "string") state.text += delta.content;
  for (const tc of delta?.tool_calls ?? []) foldOpenAiTool(state, tc);
  if (choice?.finish_reason) state.finish = choice.finish_reason;
}

function foldAnthropicBlock(state, obj) {
  const delta = obj.delta;
  if (obj.type === "content_block_start" && obj.content_block?.type === "tool_use") state.tools.set(obj.index, { id: obj.content_block.id, name: obj.content_block.name, arguments: "" });
  if (delta?.type === "text_delta") state.text += delta.text;
  if (delta?.type === "input_json_delta") {
    const cur = state.tools.get(obj.index);
    if (cur) cur.arguments += delta.partial_json;
  }
}

function foldAnthropic(state, obj) {
  foldAnthropicBlock(state, obj);
  if (obj.type === "message_delta" && obj.delta?.stop_reason) state.finish = obj.delta.stop_reason;
  if (obj.type === "message_stop") state.done = true;
}


function foldResponsesTool(state, obj) {
  if (obj.type === "response.output_item.added" && obj.item?.type === "function_call") {
    state.tools.set(obj.output_index, { id: obj.item.call_id ?? "", name: obj.item.name ?? "", arguments: "" });
  } else if (obj.type === "response.function_call_arguments.delta") {
    const cur = state.tools.get(obj.output_index);
    if (cur) cur.arguments += obj.delta;
  }
}

function foldResponses(state, obj) {
  if (obj.type === "response.output_text.delta" && typeof obj.delta === "string") state.text += obj.delta;
  foldResponsesTool(state, obj);
  if (obj.type === "response.completed" || obj.type === "response.incomplete") {
    state.finish = obj.type === "response.completed" ? "completed" : "incomplete";
    state.done = true;
  }
}

function foldGemini(state, obj) {
  for (const cand of obj.candidates ?? []) {
    for (const part of cand.content?.parts ?? []) {
      if (typeof part.text === "string") state.text += part.text;
      if (part.functionCall) {
        state.tools.set(state.tools.size, { id: part.functionCall.id ?? "", name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) });
      }
    }
    if (cand.finishReason) state.finish = cand.finishReason;
  }
}

const emptyState = () => ({ text: "", tools: new Map(), finish: null, done: false });

const LIB_PARSERS = {
  openai: {
    parse: (...a) => lib.parseOpenAiSseChunk(...a),
    flush: (...a) => lib.flushOpenAiSse(...a),
    take(state, toolMap, ev) {
      if (ev.type === "text") state.text += ev.content;
      else if (ev.type === "tool_call") lib.accumulateToolCallDelta(toolMap, ev);
      else if (ev.type === "finish") state.finish = ev.reason;
      else if (ev.type === "done") state.done = true;
    },
  },
  anthropic: {
    parse: (...a) => lib.parseAnthropicSseChunk(...a),
    flush: (...a) => lib.flushAnthropicSse(...a),
    take(state, toolMap, ev) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") state.text += ev.delta.text;
      lib.accumulateAnthropicToolUse(toolMap, ev);
      if (ev.type === "message_delta" && ev.delta?.stop_reason) state.finish = ev.delta.stop_reason;
      if (ev.type === "message_stop") state.done = true;
    },
  },
  responses: {
    parse: (...a) => lib.parseResponsesSseChunk(...a),
    flush: (...a) => lib.flushResponsesSse(...a),
    take(state, toolMap, ev) {
      if (ev.type === "response.output_text.delta") state.text += ev.delta;
      lib.accumulateResponsesFunctionCall(toolMap, ev);
      if (ev.type === "response.completed" || ev.type === "response.incomplete") {
        state.finish = ev.type === "response.completed" ? "completed" : "incomplete";
        state.done = true;
      }
    },
  },
  gemini: {
    parse: (...a) => lib.parseGeminiSseChunk(...a),
    flush: (...a) => lib.flushGeminiSse(...a),
    take(state, toolMap, ev) {
      if (ev.type === "text") state.text += ev.content;
      else if (ev.type === "function_call") toolMap.set(toolMap.size, { id: ev.id ?? "", name: ev.name, arguments: JSON.stringify(ev.args) });
      else if (ev.type === "finish") state.finish = ev.reason;
    },
  },
};

/** Run a stream through the real library, the way the README read loop does. */
function runLib(provider, chunks, onSkip) {
  const state = emptyState();
  const toolMap = new Map();
  const decoder = new TextDecoder();
  const options = onSkip ? { onSkippedLine: onSkip } : undefined;
  const handler = LIB_PARSERS[provider];
  const take = (ev) => handler.take(state, toolMap, ev);
  try {
    let buf = "";
    for (const c of chunks) {
      const r = handler.parse(c, buf, decoder, options);
      buf = r.newBuf;
      r.events.forEach(take);
    }
    handler.flush(buf, decoder, options).forEach(take);
  } catch {
    return { threw: true, result: "" };
  }
  if (provider === "responses") {
    for (const v of lib.finalizeResponsesFunctionCalls(toolMap)) state.tools.set(v.outputIndex ?? state.tools.size, { id: v.callId || v.id, name: v.name, arguments: v.arguments });
  } else {
    for (const [k, v] of toolMap) state.tools.set(k, { id: v.id, name: v.name, arguments: v.arguments });
  }
  return { threw: false, result: normalize(state) };
}

/** Handle one SSE block the way a textbook snippet does: find the data line, JSON.parse it, no try/catch. */
function naiveBlock(provider, block, state) {
  const line = block.split("\n").find((l) => l.startsWith("data: "));
  if (line === undefined) return;
  const payload = line.slice(6);
  if (payload === "[DONE]") {
    state.done = true;
    return;
  }
  const obj = JSON.parse(payload);
  if (provider === "openai") foldOpenAi(state, obj);
  else if (provider === "anthropic") foldAnthropic(state, obj);
  else if (provider === "responses") foldResponses(state, obj);
  else foldGemini(state, obj);
}

/** Naive 1: decode each chunk on its own and split it on a blank line. No buffer is carried between chunks. */
function runNaiveChunk(provider, chunks) {
  const state = emptyState();
  try {
    for (const c of chunks) for (const block of Buffer.from(c).toString("utf8").split("\n\n")) naiveBlock(provider, block, state);
  } catch {
    return { threw: true, result: "" };
  }
  return { threw: false, result: normalize(state) };
}

/** Naive 2: a streaming TextDecoder and a carried buffer, split on a blank line, JSON.parse with no guard. */
function runNaiveBuffered(provider, chunks) {
  const state = emptyState();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (const c of chunks) {
      buf += decoder.decode(c, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop();
      for (const block of parts) naiveBlock(provider, block, state);
    }
  } catch {
    return { threw: true, result: "" };
  }
  return { threw: false, result: normalize(state) };
}

const IMPLS = [
  { id: "lib", label: "sovereign-llm-stream-parsers", run: (p, chunks, onSkip) => runLib(p, chunks, onSkip) },
  { id: "naiveBuffered", label: "naive buffered split", run: (p, chunks) => runNaiveBuffered(p, chunks) },
  { id: "naiveChunk", label: "naive per-chunk split", run: (p, chunks) => runNaiveChunk(p, chunks) },
];

// ---------------------------------------------------------------- correctness cases

const PROVIDERS = ["openai", "anthropic", "responses", "gemini"];

/** Tally of passes, wrong results and crashes per implementation. */
function newTally() {
  return Object.fromEntries(IMPLS.map((i) => [i.id, { fail: 0, threw: 0 }]));
}

/** Run every implementation on one unit and record failures. accepts(result) decides a pass. */
function score(tally, provider, chunks, accepts) {
  for (const impl of IMPLS) {
    const out = impl.run(provider, chunks);
    if (out.threw) {
      tally[impl.id].threw++;
      tally[impl.id].fail++;
    } else if (!accepts(out.result)) tally[impl.id].fail++;
  }
}

function suite(id, title, what) {
  return { id, title, what, total: 0, tally: newTally(), notes: [] };
}

function caseOneByte() {
  const s = suite("one-byte", "1-byte chunks", "200 streams (100 OpenAI, 100 Anthropic), every chunk is one byte");
  const rng = mulberry32(101);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 100; i++) {
      const g = genStream(rng, provider);
      const truth = truthOf(g.events);
      score(s.tally, provider, fixed(serialize(g.events).bytes, 1), (r) => r === truth);
      s.total++;
    }
  }
  return s;
}

function caseRandomBoundaries() {
  const s = suite("random-chunks", "Random chunk boundaries", "600 runs: 200 streams, each cut into random chunks of 1 to 97 bytes three different ways");
  const rng = mulberry32(202);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 100; i++) {
      const g = genStream(rng, provider);
      const truth = truthOf(g.events);
      const bytes = serialize(g.events).bytes;
      for (let k = 0; k < 3; k++) {
        score(s.tally, provider, randomCuts(bytes, rng, 97), (r) => r === truth);
        s.total++;
      }
    }
  }
  return s;
}

function caseTwoWaySplits() {
  const s = suite("every-split", "Every two-way split", "30 short streams (15 per provider), cut in two at every byte offset");
  const rng = mulberry32(303);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 15; i++) {
      const g = genStream(rng, provider, { nText: 8, nTools: 1 });
      const truth = truthOf(g.events);
      const bytes = serialize(g.events).bytes;
      for (let k = 1; k < bytes.length; k++) {
        score(s.tally, provider, twoWay(bytes, k), (r) => r === truth);
        s.total++;
      }
    }
  }
  return s;
}

function caseUtf8() {
  const s = suite("utf8-split", "Multi-byte characters split across chunks", "emoji, ZWJ sequences, flags and CJK/Arabic/Hindi text and tool arguments: 12 streams cut at every byte offset, plus 40 streams at 1 byte per chunk");
  const rng = mulberry32(404);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 6; i++) {
      const g = genStream(rng, provider, { unicodeOnly: true, nText: 6, nTools: 1 });
      const truth = truthOf(g.events);
      const bytes = serialize(g.events).bytes;
      for (let k = 1; k < bytes.length; k++) {
        score(s.tally, provider, twoWay(bytes, k), (r) => r === truth);
        s.total++;
      }
    }
    for (let i = 0; i < 20; i++) {
      const g = genStream(rng, provider, { unicodeOnly: true });
      const truth = truthOf(g.events);
      score(s.tally, provider, fixed(serialize(g.events).bytes, 1), (r) => r === truth);
      s.total++;
    }
  }
  return s;
}

function caseFraming(eolName, eol, seed) {
  const s = suite("framing-" + eolName.toLowerCase(), eolName + " line endings", "200 streams with " + eolName + " framing, each delivered whole, one byte at a time and in random chunks (600 runs)");
  const rng = mulberry32(seed);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 100; i++) {
      const g = genStream(rng, provider);
      const truth = truthOf(g.events);
      const bytes = serialize(g.events, eol).bytes;
      for (const chunks of [whole(bytes), fixed(bytes, 1), randomCuts(bytes, rng, 97)]) {
        score(s.tally, provider, chunks, (r) => r === truth);
        s.total++;
      }
    }
  }
  return s;
}

/** Texts a correct reader may report after the connection drops at byte offset cut. */
function acceptedTruncations(events, marks, cut) {
  const accepted = new Set();
  for (const key of ["lineEnd", "firstEol", "blockEnd"]) {
    const keep = new Set();
    events.forEach((_, i) => {
      if (marks[i][key] > cut) keep.add(i);
    });
    accepted.add(JSON.stringify({ text: textUpTo(events, keep) }));
  }
  return accepted;
}

const textUpTo = (events, skip) => events.reduce((acc, e, i) => (skip.has(i) ? acc : acc + (e.meta.text ?? "")), "");

function caseTruncation() {
  const s = suite("truncated", "Connection drops mid-event", "20 streams (10 per provider) cut at every byte offset, as if the connection died there; counts crashes and lost text");
  const rng = mulberry32(505);
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 10; i++) {
      const g = genStream(rng, provider, { nText: 8, nTools: 1 });
      const { bytes, marks } = serialize(g.events);
      for (let cut = 1; cut < bytes.length; cut++) {
        const accepted = acceptedTruncations(g.events, marks, cut);
        score(s.tally, provider, [bytes.subarray(0, cut)], (r) => accepted.has(JSON.stringify({ text: JSON.parse(r).text })));
        s.total++;
      }
    }
  }
  s.notes.push("A result passes when it reports exactly the text of the lines that fully arrived, counting a line as arrived once its newline or the end of its JSON is in.");
  return s;
}

function caseCorrupted() {
  const s = suite("corrupted", "Garbled events in the middle of a stream", "200 streams where about 10% of the events are cut off halfway through their JSON, in random chunks; the library must also report each one through onSkippedLine");
  const rng = mulberry32(606);
  let reportMismatch = 0;
  for (const provider of PROVIDERS) {
    for (let i = 0; i < 100; i++) {
      const g = genStream(rng, provider);
      const protectedAt = new Set([g.events.length - 1]);
      const corrupt = new Set();
      g.events.forEach((e, k) => {
        // A garbled tool-call start (the event that carries id and name) is left alone: what a reader should rebuild without it is a design choice, not a bug.
        if (!protectedAt.has(k) && e.obj && !e.meta.tool?.id && rng() < 0.1) corrupt.add(k);
      });
      if (corrupt.size === 0) corrupt.add(1);
      const truth = truthOf(g.events, corrupt);
      const bytes = serialize(g.events, "\n", corrupt).bytes;
      const chunks = randomCuts(bytes, rng, 97);
      score(s.tally, provider, chunks, (r) => r === truth);
      let reported = 0;
      runLib(provider, chunks, (sk) => {
        if (sk.reason === "invalid-json") reported++;
      });
      if (reported !== corrupt.size) reportMismatch++;
      s.total++;
    }
  }
  s.libReportMismatch = reportMismatch;
  s.notes.push("onSkippedLine count differed from the number of garbled events in " + reportMismatch + " of " + s.total + " streams.");
  return s;
}

function caseLengthCut() {
  const s = suite("length-cut", "Tool-call arguments cut off by the token limit", "200 streams whose last tool call ends mid-JSON with finish_reason length (max_tokens for Anthropic); the finish reason and the partial arguments must come through, and the partial arguments must not parse as JSON");
  const rng = mulberry32(707);
  let parsesAnyway = 0;
  for (const provider of ["openai", "anthropic", "responses"]) {
    for (let i = 0; i < 100; i++) {
      const g = genStream(rng, provider, { nText: 4, nTools: 1 });
      const finishAt = g.events.findIndex((e) => e.meta.finish);
      const lastFrag = g.events.map((e, k) => (e.meta.tool?.frag ? k : -1)).filter((k) => k >= 0).pop();
      const cutEvents = g.events.filter((_, k) => k <= lastFrag - 2 || k >= finishAt);
      const reason = provider === "openai" ? "length" : provider === "anthropic" ? "max_tokens" : "incomplete";
      const fin = cutEvents.find((e) => e.meta.finish);
      fin.meta.finish = reason;
      if (provider === "openai") fin.obj.choices[0].finish_reason = reason;
      else if (provider === "anthropic") fin.obj.delta.stop_reason = reason;
      else {
        fin.obj.type = "response.incomplete";
        fin.eventName = "response.incomplete";
        fin.obj.response.status = "incomplete";
      }
      const truth = truthOf(cutEvents);
      const parsed = JSON.parse(truth);
      for (const t of parsed.tools) {
        try {
          JSON.parse(t.arguments);
          parsesAnyway++;
        } catch {
          // expected: the arguments were cut off
        }
      }
      score(s.tally, provider, randomCuts(serialize(cutEvents).bytes, rng, 97), (r) => r === truth);
      s.total++;
    }
  }
  s.notes.push("Final arguments parsed as complete JSON in " + parsesAnyway + " of " + s.total + " cut streams (should be 0 for the cut to be detectable).");
  return s;
}

// ---------------------------------------------------------------- throughput and memory

/** Build a long, line-aligned OpenAI-style stream of small text deltas, like a real chat completion. */
function bigOpenAiBuffer(nEvents) {
  const rng = mulberry32(808);
  const words = ["the", " model", " said", " that", " streaming", " is", " hard", " when", " chunks", " split", " anywhere", ".", " 日本語", " 🚀"];
  let s = "";
  for (let i = 0; i < nEvents; i++) {
    const delta = { content: pick(rng, words) };
    s += "data: " + JSON.stringify({ id: "chatcmpl-bench", object: "chat.completion.chunk", created: 1735000000, model: "bench-model", system_fingerprint: "fp_bench", choices: [{ index: 0, delta, logprobs: null, finish_reason: null }] }) + "\n\n";
  }
  return enc.encode(s);
}

function bigAnthropicBuffer(nEvents) {
  const rng = mulberry32(809);
  const words = ["the", " model", " said", " that", " streaming", " is", " hard", " when", " chunks", " split", " anywhere", ".", " 日本語", " 🚀"];
  let s = "";
  for (let i = 0; i < nEvents; i++) s += "event: content_block_delta\ndata: " + JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: pick(rng, words) } }) + "\n\n";
  return enc.encode(s);
}

/** Feed totalBytes of a repeating line-aligned buffer to fn in chunks of chunkSize. Returns seconds and events seen. */
function pump(unit, totalBytes, chunkSize, step) {
  let fed = 0;
  let events = 0;
  const t0 = performance.now();
  while (fed < totalBytes) {
    for (let at = 0; at < unit.length && fed < totalBytes; at += chunkSize) {
      const chunk = unit.subarray(at, Math.min(at + chunkSize, unit.length));
      events += step(chunk);
      fed += chunk.length;
    }
  }
  return { seconds: (performance.now() - t0) / 1000, events, bytes: fed };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function libStepper(provider) {
  const parse = provider === "openai" ? lib.parseOpenAiSseChunk : provider === "anthropic" ? lib.parseAnthropicSseChunk : provider === "responses" ? lib.parseResponsesSseChunk : lib.parseGeminiSseChunk;
  const decoder = new TextDecoder();
  let buf = "";
  return (chunk) => {
    const r = parse(chunk, buf, decoder);
    buf = r.newBuf;
    return r.events.length;
  };
}

function naiveStepper(provider) {
  const decoder = new TextDecoder();
  let buf = "";
  return (chunk) => {
    buf += decoder.decode(chunk, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop();
    const state = emptyState();
    for (const block of parts) naiveBlock(provider, block, state);
    return parts.length;
  };
}

function measure(label, unit, totalBytes, chunkSize, make, runs) {
  const samples = [];
  for (let i = 0; i < runs; i++) samples.push(pump(unit, totalBytes, chunkSize, make()));
  const best = samples.find((s) => s.seconds === median(samples.map((x) => x.seconds)));
  return { label, chunkSize, runs, mbPerSec: round(best.bytes / 1048576 / best.seconds), eventsPerSec: Math.round(best.events / best.seconds), megabytes: round(best.bytes / 1048576), events: best.events };
}

const round = (x) => Math.round(x * 10) / 10;

function bigResponsesBuffer(count) {
  const lines = [];
  for (let i = 0; i < count; i++) lines.push('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":"The quick brown fox jumps over the lazy dog. "}\n\n');
  return enc.encode(lines.join(""));
}

function bigGeminiBuffer(count) {
  const lines = [];
  for (let i = 0; i < count; i++) lines.push('data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"The quick brown fox jumps over the lazy dog. "}]}}]}\n\n');
  return enc.encode(lines.join(""));
}

function throughput() {
  const rows = [];
  const openAi = bigOpenAiBuffer(60000);
  const anthropic = bigAnthropicBuffer(60000);
  const responses = bigResponsesBuffer(60000);
  const gemini = bigGeminiBuffer(60000);
  const MB = 1048576;
  const plans = [
    ["OpenAI text deltas", openAi, 64 * MB, 16384],
    ["OpenAI text deltas", openAi, 64 * MB, 1024],
    ["OpenAI text deltas", openAi, 2 * MB, 1],
    ["Anthropic text deltas", anthropic, 64 * MB, 16384],
    ["Responses text deltas", responses, 64 * MB, 16384],
    ["Gemini text deltas", gemini, 64 * MB, 16384],
  ];
  for (const [name, unit, total, size] of plans) {
    const provider = name.startsWith("OpenAI") ? "openai" : name.startsWith("Anthropic") ? "anthropic" : name.startsWith("Responses") ? "responses" : "gemini";
    const runs = size === 1 ? 3 : 5;
    rows.push({ stream: name, impl: "lib", ...measure(name, unit, total, size, () => libStepper(provider), runs) });
    rows.push({ stream: name, impl: "naiveBuffered", ...measure(name, unit, total, size, () => naiveStepper(provider), runs) });
  }
  return rows;
}

function hugeLine(chunkBytes) {
  const MB = 1048576;
  const frag = "x".repeat(4096);
  const lineStart = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"';
  const body = enc.encode(lineStart + frag.repeat(1536) + '"}}]}}]}\n\n');
  const decoder = new TextDecoder();
  let buf = "";
  let events = 0;
  const t0 = performance.now();
  for (let at = 0; at < body.length; at += chunkBytes) {
    const r = lib.parseOpenAiSseChunk(body.subarray(at, at + chunkBytes), buf, decoder);
    buf = r.newBuf;
    events += r.events.length;
  }
  const seconds = (performance.now() - t0) / 1000;
  return { payloadMB: round(body.length / MB), chunkBytes, events, seconds: Math.round(seconds * 1000) / 1000 };
}

function memoryRun() {
  const MB = 1048576;
  const unit = bigOpenAiBuffer(60000);
  const gc = globalThis.gc;
  const out = { gcAvailable: typeof gc === "function", totalMB: 1024, chunkKB: 64, checkpoints: [] };
  if (!out.gcAvailable) return out;
  const step = libStepper("openai");
  let fed = 0;
  let nextMark = 128 * MB;
  while (fed < out.totalMB * MB) {
    for (let at = 0; at < unit.length && fed < out.totalMB * MB; at += 65536) {
      const chunk = unit.subarray(at, Math.min(at + 65536, unit.length));
      step(chunk);
      fed += chunk.length;
      if (fed >= nextMark) {
        gc();
        const m = process.memoryUsage();
        out.checkpoints.push({ processedMB: Math.round(fed / MB), heapUsedMB: round(m.heapUsed / MB), rssMB: round(m.rss / MB) });
        nextMark += 128 * MB;
      }
    }
  }
  const heaps = out.checkpoints.map((c) => c.heapUsedMB);
  out.heapMinMB = Math.min(...heaps);
  out.heapMaxMB = Math.max(...heaps);
  out.heapGrowthFirstToLastMB = round(heaps[heaps.length - 1] - heaps[0]);
  return out;
}

function noNewlineRun() {
  const MB = 1048576;
  const gc = globalThis.gc;
  const piece = enc.encode("x".repeat(65536));
  const decoder = new TextDecoder();
  const skipped = [];
  const options = { onSkippedLine: (s) => skipped.push(s.reason) };
  let buf = "data: ";
  let maxBuf = 0;
  const total = 256 * MB;
  for (let fed = 0; fed < total; fed += piece.length) {
    buf = lib.parseOpenAiSseChunk(piece, buf, decoder, options).newBuf;
    maxBuf = Math.max(maxBuf, buf.length);
  }
  const tail = lib.parseOpenAiSseChunk(enc.encode('\ndata: {"choices":[{"delta":{"content":"after"}}]}\n'), buf, decoder, options);
  if (typeof gc === "function") gc();
  return { fedMB: total / MB, defaultMaxLineLength: 8 * MB, maxLeftoverChars: maxBuf, skippedReports: skipped.length, skipReason: skipped[0] ?? null, nextLineParsed: tail.events.length === 1 && tail.events[0].type === "text", heapUsedMB: round(process.memoryUsage().heapUsed / MB) };
}

// ---------------------------------------------------------------- run

function sectionHeader(text) {
  console.log("\n" + text);
}

function cell(t) {
  return t.fail === 0 ? "0" : t.fail + (t.threw ? " (" + t.threw + " crashed)" : "");
}

function runCorrectness() {
  const cases = [caseOneByte(), caseRandomBoundaries(), caseTwoWaySplits(), caseUtf8(), caseFraming("LF", "\n", 11), caseFraming("CRLF", "\r\n", 12), caseFraming("CR", "\r", 13), caseTruncation(), caseCorrupted(), caseLengthCut()];
  sectionHeader("Failures by implementation (lower is better)");
  console.log("case".padEnd(46) + "runs".padStart(8) + "  lib".padEnd(8) + "naive buffered".padEnd(22) + "naive per-chunk");
  for (const c of cases) console.log(c.title.padEnd(46) + String(c.total).padStart(8) + "  " + cell(c.tally.lib).padEnd(6) + cell(c.tally.naiveBuffered).padEnd(22) + cell(c.tally.naiveChunk));
  return cases;
}

function environment() {
  const pkg = JSON.parse(readFileSync(path.join(path.dirname(libPath), "..", "package.json"), "utf8"));
  return { package: pkg.name + "@" + pkg.version, label: option("--label") ?? pkg.name + "@" + pkg.version, node: process.version, platform: process.platform + " " + process.arch, cpu: os.cpus()[0]?.model ?? "unknown", cpus: os.cpus().length, memoryGB: Math.round(os.totalmem() / 1073741824), libPath: path.relative(process.cwd(), libPath) };
}

const cases = runCorrectness();
const libFailures = cases.reduce((n, c) => n + c.tally.lib.fail, 0);
if (CHECK) {
  console.log("\nlibrary failures: " + libFailures);
  process.exit(libFailures === 0 ? 0 : 1);
}

sectionHeader("Throughput (median of runs)");
const rows = throughput();
for (const r of rows) console.log((r.stream + ", " + r.chunkSize + " B chunks, " + r.impl).padEnd(64) + (r.mbPerSec + " MB/s").padStart(12) + (r.eventsPerSec.toLocaleString("en-US") + " events/s").padStart(22));
const huge = [hugeLine(4096), hugeLine(64)];
sectionHeader("One " + huge[0].payloadMB + " MB event on a single line");
for (const h of huge) console.log("in " + h.chunkBytes + " B chunks: parsed " + h.events + " event in " + h.seconds + " s");
sectionHeader("Memory");
const memory = memoryRun();
if (memory.gcAvailable) {
  console.log("streamed " + memory.totalMB + " MB in " + memory.chunkKB + " KB chunks; heap after gc stayed between " + memory.heapMinMB + " and " + memory.heapMaxMB + " MB");
  console.log("heap growth, first checkpoint to last: " + memory.heapGrowthFirstToLastMB + " MB");
} else console.log("run with node --expose-gc for the memory section");
const noNewline = noNewlineRun();
console.log("fed " + noNewline.fedMB + " MB with no newline: leftover never exceeded " + noNewline.maxLeftoverChars + " chars, " + noNewline.skippedReports + " " + noNewline.skipReason + " report, next line parsed: " + noNewline.nextLineParsed);

const results = { date: new Date().toLocaleDateString("en-CA"), timestamp: new Date().toISOString(), environment: environment(), cases: cases.map(({ id, title, what, total, tally, notes }) => ({ id, title, what, total, tally, notes })), throughput: rows, hugeLine: huge, memory, noNewline };
const outDir = option("--out");
if (outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2) + "\n");
  const { renderReport } = await import("./benchmark-report.mjs");
  const baselinePath = option("--baseline");
  const baseline = baselinePath ? JSON.parse(readFileSync(baselinePath, "utf8")) : undefined;
  writeFileSync(path.join(outDir, "report.md"), renderReport(results, baseline));
  console.log("\nwrote " + path.join(outDir, "results.json") + " and report.md");
}

#!/usr/bin/env node
/**
 * One damaged stream, three readers.
 *
 * The stream uses CRLF framing, carries emoji and CJK text and a tool call, has one event garbled
 * in the middle, and arrives in 7-byte chunks, so characters and lines are cut anywhere. Run it after "npm run build":
 *
 *   node scripts/recovery-demo.mjs
 */
import { accumulateToolCallDelta, flushOpenAiSse, parseOpenAiSseChunk } from "../dist/index.js";

const chunk = (delta, finish = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });
const objects = [
  chunk({ content: "東京は " }),
  chunk({ content: "晴れ 🌤️ " }),
  chunk({ tool_calls: [{ index: 0, id: "call_1", function: { name: "get_weather", arguments: "" } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":"東' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: '京","unit":"C"}' } }] }),
  chunk({}, "tool_calls"),
];
const payloads = objects.map((o) => JSON.stringify(o));
const garbled = payloads[1].slice(0, 40);
const wire = [payloads[0], garbled, ...payloads.slice(2)].map((p) => "data: " + p + "\r\n\r\n").join("") + "data: [DONE]\r\n\r\n";
const bytes = new TextEncoder().encode(wire);
const CHUNK = 7;
const pieces = Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => bytes.subarray(i * CHUNK, (i + 1) * CHUNK));

const pad = (s) => s.padEnd(32);
const show = (name, verdict, detail) => console.log(pad(name) + verdict.padEnd(6) + detail);

function naive(label, feed) {
  try {
    const out = feed();
    show(label, out.text ? "ok" : "FAIL", out.text ? out.text : "0 events delivered, the blank-line split never matches CRLF");
  } catch (error) {
    show(label, "FAIL", error.name + ": " + error.message.slice(0, 44));
  }
}

console.log("stream: CRLF framing, emoji + CJK, a tool call, 1 garbled event, " + pieces.length + " chunks of " + CHUNK + " bytes");
console.log("");

naive("naive per-chunk split", () => {
  let text = "";
  for (const c of pieces) for (const block of Buffer.from(c).toString().split("\n\n")) if (block.startsWith("data: ") && !block.includes("[DONE]")) text += JSON.parse(block.slice(6)).choices[0].delta.content ?? "";
  return { text };
});

naive("naive buffered split", () => {
  const decoder = new TextDecoder();
  let buf = "";
  let text = "";
  for (const c of pieces) {
    buf += decoder.decode(c, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop();
    for (const block of parts) text += JSON.parse(block.slice(6)).choices[0].delta.content ?? "";
  }
  return { text };
});

const decoder = new TextDecoder();
const calls = new Map();
const skipped = [];
let text = "";
let buf = "";
let finish = "";
const take = (e) => {
  if (e.type === "text") text += e.content;
  else if (e.type === "tool_call") accumulateToolCallDelta(calls, e);
  else if (e.type === "finish") finish = e.reason;
};
const options = { onSkippedLine: (s) => skipped.push(s.reason) };
for (const c of pieces) {
  const r = parseOpenAiSseChunk(c, buf, decoder, options);
  buf = r.newBuf;
  r.events.forEach(take);
}
flushOpenAiSse(buf, decoder, options).forEach(take);
const call = [...calls.values()][0];
show("sovereign-llm-stream-parsers", "ok", JSON.stringify(text));
console.log(pad("") + "tool call " + call.name + "(" + call.arguments + ")");
console.log(pad("") + "finish " + finish + ", skipped " + skipped.length + " (" + skipped[0] + ")");

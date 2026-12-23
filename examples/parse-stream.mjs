#!/usr/bin/env node
/**
 * Parse an OpenAI-compatible stream that arrives in small chunks, including a
 * tool call whose arguments arrive in pieces, then read those arguments with
 * parsePartialJson while they are still incomplete.
 *
 * Run from the repository root after `npm run build`:
 *   node examples/parse-stream.mjs
 */
import {
  accumulateToolCallDelta,
  flushOpenAiSse,
  parseOpenAiSseChunk,
  parsePartialJson,
} from "../dist/index.js";

const wire =
  'data: {"choices":[{"delta":{"content":"Tokyo is sunny "}}]}\n\n' +
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}\n\n' +
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Tokyo\\"}"}}]}}]}\n\n' +
  "data: [DONE]\n\n";

const bytes = new TextEncoder().encode(wire);
const decoder = new TextDecoder(); // one decoder per stream
const calls = new Map();
let buf = "";
let text = "";

for (let offset = 0; offset < bytes.length; offset += 7) {
  const chunk = bytes.subarray(offset, offset + 7);
  const { events, newBuf } = parseOpenAiSseChunk(chunk, buf, decoder);
  buf = newBuf;
  for (const event of events) {
    if (event.type === "text") text += event.content;
    if (event.type === "tool_call") {
      accumulateToolCallDelta(calls, event);
      const partial = parsePartialJson([...calls.values()][0].arguments);
      console.log("arguments so far:", JSON.stringify(partial));
    }
  }
}
for (const event of flushOpenAiSse(buf, decoder)) {
  if (event.type === "text") text += event.content;
}

console.log("text:", text);
console.log("tool calls:", JSON.stringify([...calls.values()]));

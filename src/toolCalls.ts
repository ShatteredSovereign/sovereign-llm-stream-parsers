/**
 * Rebuild complete tool calls from OpenAI-style streamed deltas.
 *
 * @packageDocumentation
 */

import type { SseToolCallDelta } from "./openai.js";

/** A tool call rebuilt from its deltas. */
export interface AccumulatedToolCall {
  /** The provider's id, or `tc_<index>` until one arrives. */
  id: string;
  /** The function name, or `""` until one arrives. */
  name: string;
  /** The concatenated arguments: a raw JSON string that is not parsed here. */
  arguments: string;
}

/**
 * Fold one tool call delta into `acc`, keyed by the delta's `index`, and return
 * the updated entry.
 *
 * The entry is created on the first delta seen for an index. Later deltas set
 * the id and name when present and append argument fragments. `arguments` is
 * never parsed: call `JSON.parse` on it once the stream has finished, and
 * handle invalid JSON, which models can produce.
 *
 * Anthropic `tool_use` blocks use a different delta shape and are not handled
 * here.
 *
 * @param acc - Map of in-progress calls, shared across deltas of one response.
 * @param delta - A `tool_call` event from `parseOpenAiSseChunk`.
 * @returns The updated entry for `delta.index`.
 */
export function accumulateToolCallDelta(
  acc: Map<number, AccumulatedToolCall>,
  delta: SseToolCallDelta,
): AccumulatedToolCall {
  let entry = acc.get(delta.index);
  if (!entry) {
    entry = { id: delta.id || `tc_${String(delta.index)}`, name: delta.functionName ?? "", arguments: "" };
    acc.set(delta.index, entry);
  }
  if (delta.id) entry.id = delta.id;
  if (delta.functionName) entry.name = delta.functionName;
  if (delta.argumentsFragment) entry.arguments += delta.argumentsFragment;
  return entry;
}

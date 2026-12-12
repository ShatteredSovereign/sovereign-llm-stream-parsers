/**
 * Rebuild complete tool inputs from Anthropic content block events.
 *
 * @packageDocumentation
 */

import type { AnthropicSseEvent } from "./anthropic.js";
import { isRecord } from "./lines.js";

/** A `tool_use` or `server_tool_use` block rebuilt from its events. */
export interface AccumulatedAnthropicToolUse {
  /** The block's id (`toolu_...` or `srvtoolu_...`), or `""` if the stream sent none. */
  id: string;
  /** The tool name, or `""` if the stream sent none. */
  name: string;
  /** The concatenated `partial_json` fragments: a raw JSON string that is not parsed here. */
  arguments: string;
  /** `true` once `content_block_stop` has arrived for the block. Until then `arguments` may be incomplete JSON. */
  complete: boolean;
  /** `true` for `server_tool_use`, a tool the API ran itself, so there is nothing for the caller to run. */
  serverTool: boolean;
}

/** `value` as a block index, when it is a non-negative whole number. */
function blockIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Mark the block at `index` complete, if one is tracked. */
function stopBlock(
  acc: Map<number, AccumulatedAnthropicToolUse>,
  index: number | undefined,
): AccumulatedAnthropicToolUse | undefined {
  const entry = index === undefined ? undefined : acc.get(index);
  if (entry) entry.complete = true;
  return entry;
}

/** Start (or restart) tracking at `index`, when `block` is a tool block; stop tracking it otherwise. */
function startBlock(
  acc: Map<number, AccumulatedAnthropicToolUse>,
  index: number,
  block: unknown,
): AccumulatedAnthropicToolUse | undefined {
  const type = isRecord(block) ? block["type"] : undefined;
  if (!isRecord(block) || (type !== "tool_use" && type !== "server_tool_use")) {
    acc.delete(index);
    return undefined;
  }
  const entry: AccumulatedAnthropicToolUse = {
    id: typeof block["id"] === "string" ? block["id"] : "",
    name: typeof block["name"] === "string" ? block["name"] : "",
    arguments: "",
    complete: false,
    serverTool: type === "server_tool_use",
  };
  acc.set(index, entry);
  return entry;
}

/** Append an `input_json_delta` fragment to the block at `index`, if one is tracked. */
function appendFragment(
  acc: Map<number, AccumulatedAnthropicToolUse>,
  index: number,
  delta: unknown,
): AccumulatedAnthropicToolUse | undefined {
  const entry = acc.get(index);
  if (!entry || !isRecord(delta) || delta["type"] !== "input_json_delta") return undefined;
  const fragment = delta["partial_json"];
  if (typeof fragment === "string") entry.arguments += fragment;
  return entry;
}

/**
 * Fold one Anthropic event into `acc`, keyed by the content block `index`.
 *
 * A `content_block_start` for a `tool_use` or `server_tool_use` block creates
 * an entry, `input_json_delta` fragments are appended to it, and
 * `content_block_stop` marks it complete. Every other event, and every
 * fragment or stop for a block that was not started here, is ignored. The
 * input is never parsed: call `JSON.parse` on `arguments` after `complete` is
 * `true`, and handle invalid JSON, which models can produce. A tool that takes
 * no arguments ends with an empty `arguments`, not `"{}"`.
 *
 * Use one map per message. A start at an index that is already tracked
 * replaces the entry, so a map reused across messages cannot carry a fragment
 * over.
 *
 * @param acc - Map of tracked blocks, shared across the events of one message.
 * @param event - An event from `parseAnthropicSseChunk`.
 * @returns The entry the event created or changed, or `undefined` when the event did not concern a tool block.
 */
export function accumulateAnthropicToolUse(
  acc: Map<number, AccumulatedAnthropicToolUse>,
  event: AnthropicSseEvent,
): AccumulatedAnthropicToolUse | undefined {
  switch (event.type) {
    case "content_block_start": {
      const index = blockIndex(event.index);
      return index === undefined ? undefined : startBlock(acc, index, event.content_block);
    }
    case "content_block_delta": {
      const index = blockIndex(event.index);
      return index === undefined ? undefined : appendFragment(acc, index, event.delta);
    }
    case "content_block_stop":
      return stopBlock(acc, blockIndex(event.index));
    default:
      return undefined;
  }
}

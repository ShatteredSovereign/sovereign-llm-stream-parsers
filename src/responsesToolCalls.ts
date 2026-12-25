/**
 * Rebuild complete function calls from Responses API streaming events.
 *
 * @packageDocumentation
 */

import type {
  ResponsesFunctionCallArgumentsDelta,
  ResponsesFunctionCallArgumentsDone,
  ResponsesOutputItem,
  ResponsesOutputItemEvent,
  ResponsesSseEvent,
} from "./responses.js";

/** A Responses API `function_call` item rebuilt from its streaming events. */
export interface AccumulatedResponsesFunctionCall {
  /** The output item id (`fc_...`), or `""` if the stream sent none. */
  id: string;
  /** The tool call id (`call_...`) used to submit tool outputs, or `""` if absent. */
  callId: string;
  /** The function name, or `""` if absent. */
  name: string;
  /** The raw JSON arguments string; not parsed here. */
  arguments: string;
  /** Zero-based `output_index` in the response, when known. */
  outputIndex?: number;
  /** `true` once `function_call_arguments.done` or `output_item.done` has arrived. */
  complete: boolean;
}

/** Look up an existing entry by outputIndex, promoting its key to `itemId` if one arrived later. */
/** Promote an untitled `output_index:N` entry to `itemId` when an id arrives later. */
function promoteFallback(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  fallbackKey: string,
  entry: AccumulatedResponsesFunctionCall,
  itemId: string | undefined,
): AccumulatedResponsesFunctionCall {
  if (!itemId) return entry;
  acc.delete(fallbackKey);
  entry.id = itemId;
  acc.set(itemId, entry);
  return entry;
}

function findByOutputIndex(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  itemId: string | undefined,
  outputIndex: number,
): AccumulatedResponsesFunctionCall | undefined {
  const fallbackKey = `output_index:${String(outputIndex)}`;
  const byFallback = acc.get(fallbackKey);
  if (byFallback && byFallback.id === "") return promoteFallback(acc, fallbackKey, byFallback, itemId);
  for (const entry of acc.values()) {
    if (entry.outputIndex === outputIndex && (!itemId || entry.id === "")) return entry;
  }
  return undefined;
}

/** Find an existing entry by item id or matching outputIndex, or create one. */
function findByItemId(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  itemId: string | undefined,
  outputIndex: number | undefined,
): AccumulatedResponsesFunctionCall | undefined {
  if (!itemId) return undefined;
  const existing = acc.get(itemId);
  if (existing && existing.outputIndex === undefined && outputIndex !== undefined) existing.outputIndex = outputIndex;
  return existing;
}

function uniqueFallbackKey(acc: ReadonlyMap<string, AccumulatedResponsesFunctionCall>, base: string): string {
  if (!acc.has(base)) return base;
  let suffix = 1;
  while (acc.has(`${base}#${String(suffix)}`)) suffix += 1;
  return `${base}#${String(suffix)}`;
}

function entryKey(
  acc: ReadonlyMap<string, AccumulatedResponsesFunctionCall>,
  itemId: string | undefined,
  outputIndex: number | undefined,
): string {
  if (itemId) return itemId;
  const base = outputIndex !== undefined ? `output_index:${String(outputIndex)}` : `fn_${String(acc.size)}`;
  return uniqueFallbackKey(acc, base);
}

function findOrCreate(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  itemId: string | undefined,
  outputIndex: number | undefined,
): AccumulatedResponsesFunctionCall {
  const existing = findByItemId(acc, itemId, outputIndex) ?? (outputIndex !== undefined ? findByOutputIndex(acc, itemId, outputIndex) : undefined);
  if (existing) return existing;
  const entry: AccumulatedResponsesFunctionCall = {
    id: itemId ?? "",
    callId: "",
    name: "",
    arguments: "",
    ...(outputIndex !== undefined ? { outputIndex } : {}),
    complete: false,
  };
  acc.set(entryKey(acc, itemId, outputIndex), entry);
  return entry;
}

/** Apply metadata from an `output_item.added` or `output_item.done` function_call item. */
function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function applyOutputItem(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  event: ResponsesOutputItemEvent,
  item: ResponsesOutputItem,
): AccumulatedResponsesFunctionCall {
  const entry = findOrCreate(acc, nonEmptyStr(item.id), event.output_index);
  entry.callId = nonEmptyStr(item.call_id) ?? entry.callId;
  entry.name = nonEmptyStr(item.name) ?? entry.name;
  if (entry.arguments === "") entry.arguments = nonEmptyStr(item.arguments) ?? "";
  if (event.type === "response.output_item.done") entry.complete = true;
  return entry;
}

/** Apply a `response.function_call_arguments.delta` event. */
function applyArgsDelta(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  event: ResponsesFunctionCallArgumentsDelta,
): AccumulatedResponsesFunctionCall {
  const itemId = event.item_id && event.item_id !== "" ? event.item_id : undefined;
  const entry = findOrCreate(acc, itemId, event.output_index);
  entry.arguments += event.delta;
  return entry;
}

/** Apply a `response.function_call_arguments.done` event. */
function applyArgsDone(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  event: ResponsesFunctionCallArgumentsDone,
): AccumulatedResponsesFunctionCall {
  const itemId = event.item_id && event.item_id !== "" ? event.item_id : undefined;
  const entry = findOrCreate(acc, itemId, event.output_index);
  if (event.name && event.name !== "") entry.name = event.name;
  if (event.arguments !== "" || entry.arguments === "") entry.arguments = event.arguments;
  entry.complete = true;
  return entry;
}

/**
 * Fold one Responses API event into `acc`.
 *
 * Tracks `function_call` items across `response.output_item.added`,
 * `response.function_call_arguments.delta`,
 * `response.function_call_arguments.done`, and `response.output_item.done`.
 * Resilient to out-of-order or missing `output_item.added` metadata. Non-function
 * items and all other events are ignored and return `undefined`.
 *
 * Use one `Map` per response. Arguments are never parsed here; call
 * `JSON.parse` once `complete` is `true` and handle invalid JSON.
 *
 * @param acc - Map of tracked function calls, shared across events of one response.
 * @param event - An event from {@link parseResponsesSseChunk} or {@link parseResponsesSseLine}.
 * @returns The created or updated entry, or `undefined` if the event did not concern a function call.
 */
export function accumulateResponsesFunctionCall(
  acc: Map<string, AccumulatedResponsesFunctionCall>,
  event: ResponsesSseEvent,
): AccumulatedResponsesFunctionCall | undefined {
  switch (event.type) {
    case "response.output_item.added":
    case "response.output_item.done":
      return event.item?.type === "function_call" ? applyOutputItem(acc, event, event.item) : undefined;
    case "response.function_call_arguments.delta":
      return applyArgsDelta(acc, event);
    case "response.function_call_arguments.done":
      return applyArgsDone(acc, event);
    default:
      return undefined;
  }
}

/**
 * Return accumulated Responses API function calls in deterministic output order
 * (ascending `outputIndex`, with entries lacking an `outputIndex` last in
 * insertion order).
 *
 * @param acc - Map populated by {@link accumulateResponsesFunctionCall}.
 * @returns Ordered array of accumulated function calls.
 */
export function finalizeResponsesFunctionCalls(
  acc: ReadonlyMap<string, AccumulatedResponsesFunctionCall>,
): AccumulatedResponsesFunctionCall[] {
  return [...acc.values()].sort((a, b) => {
    const ai = a.outputIndex ?? Number.MAX_SAFE_INTEGER;
    const bi = b.outputIndex ?? Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
}

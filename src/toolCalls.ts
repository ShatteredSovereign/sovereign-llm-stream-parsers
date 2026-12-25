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

/** The map the caller passes to {@link accumulateToolCallDelta}. */
type Calls = Map<number, AccumulatedToolCall>;

/** What placing an unindexed delta needs to know about a map, without scanning it. */
interface Cursor {
  /** `map.size` when this was built or last updated; a different size means the caller changed the map. */
  size: number;
  /** Key of the entry added most recently, or `undefined` when the map is empty. */
  latest: number | undefined;
  /** One past the highest key. */
  next: number;
  /** Key of the entry that holds each id. May be stale; every use is checked against the map. */
  byId: Map<string, number>;
  /** True once two calls have been seen holding the same id, after which lookups scan the map. */
  ambiguous: boolean;
}

/**
 * Cursors by map. This is a memo only: it makes placement constant time
 * instead of a scan of every call so far (which a server sending thousands of
 * calls could turn into seconds of CPU), and a cursor that is missing or out
 * of date is rebuilt from the map, so results never depend on it.
 */
const cursors = new WeakMap<Calls, Cursor>();

/** Note that the call at `key` holds `id`, and flag the cursor when another call already does. */
function remember(acc: Calls, cursor: Cursor, id: string, key: number): void {
  const known = cursor.byId.get(id);
  if (known === key) return;
  if (known !== undefined && acc.get(known)?.id === id) cursor.ambiguous = true;
  else cursor.byId.set(id, key);
}

/** Find a safe, unused non-negative integer key starting at `start`, falling back to 0 on overflow. */
function nextFreeKey(acc: Calls, start: number): number {
  let candidate = start;
  while (acc.has(candidate)) {
    candidate = candidate < Number.MAX_SAFE_INTEGER ? candidate + 1 : 0;
  }
  return candidate;
}

/** Advance `cursor.next` past `key` without overflowing `Number.MAX_SAFE_INTEGER`. */
function advanceNext(current: number, key: number): number {
  if (!Number.isSafeInteger(key) || key >= Number.MAX_SAFE_INTEGER) return current;
  return Math.max(current, key + 1);
}

/** Build a cursor from what `acc` holds now. */
function buildCursor(acc: Calls): Cursor {
  const cursor: Cursor = { size: acc.size, latest: undefined, next: 0, byId: new Map(), ambiguous: false };
  for (const [key, call] of acc) {
    cursor.latest = key;
    cursor.next = advanceNext(cursor.next, key);
    remember(acc, cursor, call.id, key);
  }
  return cursor;
}

/** The cursor for `acc`, rebuilt when the caller has added or removed entries since it was made. */
function cursorFor(acc: Calls): Cursor {
  const known = cursors.get(acc);
  if (known?.size === acc.size) return known;
  const fresh = buildCursor(acc);
  cursors.set(acc, fresh);
  return fresh;
}

/**
 * The key of the first call that holds `id`, or `undefined`. The id index is
 * trusted for a miss, and checked for a hit: a stale hit, or two calls with
 * one id, falls back to scanning the map.
 */
function keyOfId(acc: Calls, cursor: Cursor, id: string): number | undefined {
  const key = cursor.byId.get(id);
  if (key === undefined) return cursor.ambiguous ? scanForId(acc, id) : undefined;
  if (!cursor.ambiguous && acc.get(key)?.id === id) return key;
  return scanForId(acc, id);
}

/** The key of the first call in `acc` that holds `id`, by scanning. */
function scanForId(acc: Calls, id: string): number | undefined {
  for (const [key, call] of acc) if (call.id === id) return key;
  return undefined;
}

/**
 * The key for a delta that carried no `index`.
 *
 * Such a stream has to say where a new call begins some other way, and it
 * does so with the id or the name, which an ordinary continuation never
 * repeats. A delta with an id already in `acc` continues that call. A delta
 * with any other id begins a call. Without an id, a name begins a call when
 * the latest one already has a name. Everything else is a fragment of the
 * latest call.
 */
function unindexedKey(acc: Calls, cursor: Cursor, delta: SseToolCallDelta): number {
  if (cursor.latest === undefined) return 0;
  if (delta.id) return keyOfId(acc, cursor, delta.id) ?? nextFreeKey(acc, cursor.next);
  const latest = acc.get(cursor.latest);
  if (delta.functionName && latest?.name !== "") return nextFreeKey(acc, cursor.next);
  return cursor.latest;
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
 * A delta with `indexMissing` set has no usable index (Gemini's
 * OpenAI-compatible endpoint sends none), so it is placed by its id and name
 * instead, and the keys of `acc` are then assigned by this function: 0, 1, 2
 * and so on after the highest key already present. Parallel calls therefore
 * stay separate instead of overwriting one another at index 0. Add, remove
 * or edit entries of `acc` only between calls; a change in the map's size
 * is noticed, but replacing an entry with another that has a different id
 * and leaving the size unchanged is not. The rules are
 * heuristics for a malformed stream: a server that sends no index and reuses
 * an id for two calls cannot be told apart.
 *
 * Anthropic `tool_use` blocks use a different delta shape and are not handled
 * here.
 *
 * @param acc - Map of in-progress calls, shared across deltas of one response.
 * @param delta - A `tool_call` event from `parseOpenAiSseChunk`.
 * @returns The updated entry for the call the delta belongs to.
 */
export function accumulateToolCallDelta(acc: Calls, delta: SseToolCallDelta): AccumulatedToolCall {
  const cursor = cursorFor(acc);
  const key = delta.indexMissing ? unindexedKey(acc, cursor, delta) : delta.index;
  let entry = acc.get(key);
  if (!entry) {
    entry = { id: delta.id || `tc_${String(key)}`, name: delta.functionName ?? "", arguments: "" };
    acc.set(key, entry);
    cursor.size = acc.size;
    cursor.latest = key;
    cursor.next = advanceNext(cursor.next, key);
  }
  if (delta.id) {
    entry.id = delta.id;
    remember(acc, cursor, delta.id, key);
  }
  if (delta.functionName) entry.name = delta.functionName;
  if (delta.argumentsFragment) entry.arguments += delta.argumentsFragment;
  return entry;
}

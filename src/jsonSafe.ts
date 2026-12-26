/**
 * Hostile-JSON guards shared by the SSE parsers.
 *
 * Internal module: not exported from the package entry point. Depth is
 * measured before `JSON.parse`, and parsed values are copied onto fresh
 * objects with `defineProperty`. Raw C0/DEL on the wire is rejected; escaped
 * controls inside JSON strings stay plain data, matching `JSON.parse`.
 *
 * @packageDocumentation
 */

/** True when `value` is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deepest `{` / `[` nesting accepted in one SSE `data:` payload. */
export const MAX_SSE_JSON_DEPTH = 64;

/** Why a payload was refused before it became a parser object. */
export type JsonReject = "invalid-json" | "not-an-object" | "too-deep" | "invalid-control";

/** Outcome of {@link readSafeJsonObject}. */
export type SafeJsonResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly reason: JsonReject };

/** True when `text` contains a C0 control other than tab, or DEL. */
export function hasDisallowedRawControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x7f || (c < 0x20 && c !== 0x09)) return true;
  }
  return false;
}

interface ScanState {
  depth: number;
  inString: boolean;
  escape: boolean;
}

function stepScan(state: ScanState, c: number, maxDepth: number): boolean {
  if (state.inString) {
    stepString(state, c);
    return true;
  }
  if (c === 0x22) {
    state.inString = true;
    return true;
  }
  if (c === 0x7b || c === 0x5b) return openDepth(state, maxDepth);
  if ((c === 0x7d || c === 0x5d) && state.depth > 0) state.depth--;
  return true;
}

function stepString(state: ScanState, c: number): void {
  if (state.escape) state.escape = false;
  else if (c === 0x5c) state.escape = true;
  else if (c === 0x22) state.inString = false;
}

function openDepth(state: ScanState, maxDepth: number): boolean {
  state.depth++;
  return state.depth <= maxDepth;
}

/**
 * True when `{` / `[` nesting in `text` exceeds `maxDepth`.
 *
 * Quotes and escapes are honoured so braces inside strings do not count.
 */
export function exceedsJsonDepth(text: string, maxDepth: number): boolean {
  const state: ScanState = { depth: 0, inString: false, escape: false };
  for (let i = 0; i < text.length; i++) {
    if (!stepScan(state, text.charCodeAt(i), maxDepth)) return true;
  }
  return false;
}

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function cloneArray(value: unknown[]): unknown[] {
  return value.map((entry) => cloneJsonValue(entry));
}

function cloneObject(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) defineOwn(out, key, cloneJsonValue(value[key]));
  return out;
}

/**
 * Copy a JSON value onto fresh arrays and objects.
 *
 * Keys such as `__proto__` become own properties.
 */
export function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return cloneArray(value);
  if (isRecord(value)) return cloneObject(value);
  return value;
}

function parsePayload(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    // Malformed JSON is expected on a lossy stream; the caller reports the skip.
    return PARSE_FAILED;
  }
}

const PARSE_FAILED = Symbol("parse-failed");

/**
 * Parse `payload` as a JSON object after depth, control-character and
 * prototype-safe copy checks. Never throws.
 */
export function readSafeJsonObject(payload: string): SafeJsonResult {
  if (hasDisallowedRawControl(payload)) return { ok: false, reason: "invalid-control" };
  if (exceedsJsonDepth(payload, MAX_SSE_JSON_DEPTH)) return { ok: false, reason: "too-deep" };
  const parsed = parsePayload(payload);
  if (parsed === PARSE_FAILED) return { ok: false, reason: "invalid-json" };
  if (!isRecord(parsed)) return { ok: false, reason: "not-an-object" };
  return { ok: true, value: cloneObject(parsed) };
}

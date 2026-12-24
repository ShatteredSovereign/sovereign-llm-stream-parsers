/**
 * Tolerant parser for incomplete JSON, as streamed tool-call arguments arrive.
 *
 * The parser is iterative: containers live on an explicit stack, so nesting
 * depth is bounded by a cap rather than by the JavaScript call stack.
 *
 * @packageDocumentation
 */

import { Ch, isDigit, readLiteral, readNumber, readString } from "./partialJsonTokens.js";
import type { Frame, ParseState, TokenRead } from "./partialJsonTokens.js";

/** The result of {@link parsePartialJson}. It never throws. */
export type PartialJsonResult =
  | {
      ok: true;
      /** The value parsed so far, with incomplete parts closed or dropped. */
      value: unknown;
      /** `true` when the input is one complete, valid JSON value (plus optional whitespace). */
      complete: boolean;
    }
  | {
      /** The input cannot be read as JSON, even allowing for truncation: it is malformed, empty, or over a limit. */
      ok: false;
    };

/** Options for {@link parsePartialJson}. */
export interface PartialJsonOptions {
  /** The deepest nesting of arrays and objects allowed. Default 64 (1..1000). */
  maxDepth?: number | undefined;
  /** The longest input accepted, in UTF-16 code units. Default 8 MiB. */
  maxLength?: number | undefined;
}

const DEFAULT_MAX_DEPTH = 64;
const MAX_DEPTH_LIMIT = 1000;
const DEFAULT_MAX_LENGTH = 8 * 1024 * 1024;
const FAIL: PartialJsonResult = { ok: false };

function isSpace(c: number): boolean {
  return c === Ch.Space || c === Ch.Tab || c === Ch.Lf || c === Ch.Cr;
}

function skipSpace(s: ParseState): void {
  const { text } = s;
  while (s.pos < text.length && isSpace(text.charCodeAt(s.pos))) s.pos++;
}

function readLimit(value: number | undefined, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) return undefined;
  return value;
}

function emit(s: ParseState, value: unknown): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top === undefined) {
    s.root = value;
    s.hasRoot = true;
    s.rootDone = true;
    return true;
  }
  if (top.phase !== "value") return false;
  if (top.kind === "array") top.array.push(value);
  else Object.defineProperty(top.object, top.key, { value, enumerable: true, writable: true, configurable: true });
  top.phase = "comma";
  return true;
}

function open(s: ParseState, kind: "array" | "object"): boolean {
  const top = s.stack[s.stack.length - 1];
  if (s.stack.length === 0 ? s.hasRoot : top?.phase !== "value") return false;
  if (s.stack.length >= s.maxDepth) return false;
  s.stack.push({ kind, array: [], object: {}, phase: kind === "array" ? "value" : "key", key: "" });
  s.pos++;
  return true;
}

function canCloseFrame(top: Frame): boolean {
  if (top.phase === "colon") return false;
  if (top.kind === "object" && top.phase === "value") return false;
  if (top.phase === "comma") return true;
  return top.kind === "object" ? Object.keys(top.object).length === 0 : top.array.length === 0;
}

function close(s: ParseState, kind: "array" | "object"): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind !== kind || !canCloseFrame(top)) return false;
  s.stack.pop();
  s.pos++;
  return emit(s, kind === "array" ? top.array : top.object);
}

function comma(s: ParseState): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.phase !== "comma") return false;
  top.phase = top.kind === "array" ? "value" : "key";
  s.pos++;
  return true;
}

function colon(s: ParseState): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind !== "object" || top.phase !== "colon") return false;
  top.phase = "value";
  s.pos++;
  return true;
}

function quote(s: ParseState): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind === "object" && top.phase === "key") {
    const read = readString(s);
    if (!read.valid) return false;
    if (!read.closed) return true;
    top.key = read.value;
    top.phase = "colon";
    return true;
  }
  const read = readString(s);
  return read.valid && emit(s, read.value);
}

function token(s: ParseState, read: (s: ParseState) => TokenRead): boolean {
  const result = read(s);
  if (!result.ok) return false;
  if (!("value" in result)) return true;
  return emit(s, result.value);
}

const STEP_HANDLERS: ReadonlyMap<number, (s: ParseState) => boolean> = new Map<number, (s: ParseState) => boolean>([
  [Ch.LBrace, (s): boolean => open(s, "object")],
  [Ch.LBracket, (s): boolean => open(s, "array")],
  [Ch.RBrace, (s): boolean => close(s, "object")],
  [Ch.RBracket, (s): boolean => close(s, "array")],
  [Ch.Comma, comma],
  [Ch.Colon, colon],
  [Ch.Quote, quote],
]);

function step(s: ParseState): boolean {
  const c = s.text.charCodeAt(s.pos);
  const handler = STEP_HANDLERS.get(c);
  if (handler !== undefined) return handler(s);
  if (c === Ch.Minus || isDigit(c)) return token(s, readNumber);
  if (c >= 0x61 && c <= 0x7a) return token(s, readLiteral);
  return false;
}

function closeOpen(s: ParseState): void {
  let top = s.stack.pop();
  while (top !== undefined) {
    const value = top.kind === "array" ? top.array : top.object;
    const parent = s.stack.pop();
    if (parent === undefined) { s.root = value; s.hasRoot = true; return; }
    if (parent.kind === "array") parent.array.push(value);
    else Object.defineProperty(parent.object, parent.key, { value, enumerable: true, writable: true, configurable: true });
    top = parent;
  }
}

function runParseLoop(s: ParseState): boolean {
  for (;;) {
    skipSpace(s);
    if (s.pos >= s.text.length) return true;
    if (s.rootDone || !step(s)) return false;
  }
}

function parseInner(text: string, options: PartialJsonOptions): PartialJsonResult {
  if (typeof text !== "string") return FAIL;
  const maxDepth = readLimit(options.maxDepth, DEFAULT_MAX_DEPTH, MAX_DEPTH_LIMIT);
  const maxLength = readLimit(options.maxLength, DEFAULT_MAX_LENGTH, Number.MAX_SAFE_INTEGER);
  if (maxDepth === undefined || maxLength === undefined || text.length > maxLength) return FAIL;
  const s: ParseState = { text, pos: 0, stack: [], maxDepth, root: undefined, hasRoot: false, rootDone: false, truncated: false };
  if (!runParseLoop(s)) return FAIL;
  if (s.rootDone) return { ok: true, value: s.root, complete: !s.truncated };
  if (s.stack.length === 0) return FAIL;
  closeOpen(s);
  return { ok: true, value: s.root, complete: false };
}

/**
 * Parse JSON that may be cut off, as streamed tool-call `arguments` are.
 *
 * Accepts complete JSON and incomplete input (unclosed containers/strings, trailing commas,
 * dangling keys/colons, truncated numbers and literals). Never throws.
 *
 * @param text - The JSON text received so far.
 * @param options - Depth and size limits.
 */
export function parsePartialJson(text: string, options: PartialJsonOptions = {}): PartialJsonResult {
  try {
    return parseInner(text, options);
  } catch {
    return FAIL;
  }
}

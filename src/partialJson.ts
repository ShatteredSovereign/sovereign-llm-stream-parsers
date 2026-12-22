/**
 * Tolerant parser for incomplete JSON, as streamed tool-call arguments arrive.
 *
 * The parser is iterative: containers live on an explicit stack, so nesting
 * depth is bounded by a cap rather than by the JavaScript call stack.
 *
 * @packageDocumentation
 */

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
  /**
   * The deepest nesting of arrays and objects allowed. Default 64. Must be a
   * whole number from 1 to 1000. Deeper input returns `{ ok: false }`.
   */
  maxDepth?: number | undefined;
  /**
   * The longest input accepted, in UTF-16 code units. Default 8 MiB
   * (`8 * 1024 * 1024`), the same as the parsers' default line limit. Longer
   * input returns `{ ok: false }`.
   */
  maxLength?: number | undefined;
}

const DEFAULT_MAX_DEPTH = 64;
const MAX_DEPTH_LIMIT = 1000;
const DEFAULT_MAX_LENGTH = 8 * 1024 * 1024;
const FAIL: PartialJsonResult = { ok: false };

const Ch = {
  Tab: 0x09,
  Lf: 0x0a,
  Cr: 0x0d,
  Space: 0x20,
  Quote: 0x22,
  Plus: 0x2b,
  Comma: 0x2c,
  Minus: 0x2d,
  Dot: 0x2e,
  Zero: 0x30,
  Nine: 0x39,
  Colon: 0x3a,
  UpperE: 0x45,
  LBracket: 0x5b,
  Backslash: 0x5c,
  RBracket: 0x5d,
  LowerE: 0x65,
  LBrace: 0x7b,
  RBrace: 0x7d,
} as const;

/** What a container on the stack is waiting for. */
type Phase = "value" | "key" | "colon" | "comma";

interface Frame {
  readonly kind: "array" | "object";
  readonly array: unknown[];
  readonly object: Record<string, unknown>;
  phase: Phase;
  key: string;
}

/** Mutable parse state shared by the step functions. */
interface State {
  readonly text: string;
  pos: number;
  readonly stack: Frame[];
  readonly maxDepth: number;
  root: unknown;
  hasRoot: boolean;
  rootDone: boolean;
  /** Set when the input ended inside a value, so the result is not complete. */
  truncated: boolean;
}

function isSpace(c: number): boolean {
  return c === Ch.Space || c === Ch.Tab || c === Ch.Lf || c === Ch.Cr;
}

function isDigit(c: number): boolean {
  return c >= Ch.Zero && c <= Ch.Nine;
}

function skipSpace(s: State): void {
  const { text } = s;
  while (s.pos < text.length && isSpace(text.charCodeAt(s.pos))) s.pos++;
}

/** Read a positive option, falling back to the default; `undefined` when invalid. */
function readLimit(value: number | undefined, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) return undefined;
  return value;
}

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

function hexValue(c: number): number {
  if (c >= Ch.Zero && c <= Ch.Nine) return c - Ch.Zero;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return -1;
}

/** Result of reading a string: its text, and whether the closing quote was found. */
interface StringRead {
  readonly value: string;
  readonly closed: boolean;
  readonly valid: boolean;
}

/**
 * Read a \uXXXX escape starting at the backslash. Returns the decoded unit,
 * or `undefined` when the escape runs past the end (truncated), or `null` when malformed.
 */
function readUnicodeEscape(s: State): string | null | undefined {
  const { text } = s;
  if (s.pos + 6 > text.length) {
    for (let i = s.pos + 2; i < text.length; i++) {
      if (hexValue(text.charCodeAt(i)) < 0) return null;
    }
    return undefined;
  }
  let code = 0;
  for (let i = s.pos + 2; i < s.pos + 6; i++) {
    const h = hexValue(text.charCodeAt(i));
    if (h < 0) return null;
    code = code * 16 + h;
  }
  s.pos += 6;
  return String.fromCharCode(code);
}

/** Read one escape sequence inside a string. Returns the decoded text, or a marker. */
function readEscape(s: State): string | null | undefined {
  const { text } = s;
  if (s.pos + 1 >= text.length) return undefined;
  const next = text.charAt(s.pos + 1);
  if (next === "u") return readUnicodeEscape(s);
  const simple = ESCAPES.get(next);
  if (simple === undefined) return null;
  s.pos += 2;
  return simple;
}

/** Read a JSON string whose opening quote is at `s.pos`. */
function readString(s: State): StringRead {
  const { text } = s;
  const parts: string[] = [];
  let start = s.pos + 1;
  let i = start;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === Ch.Quote) {
      parts.push(text.slice(start, i));
      s.pos = i + 1;
      return { value: parts.join(""), closed: true, valid: true };
    }
    if (c < Ch.Space) return { value: "", closed: false, valid: false };
    if (c !== Ch.Backslash) {
      i++;
      continue;
    }
    parts.push(text.slice(start, i));
    s.pos = i;
    const decoded = readEscape(s);
    if (decoded === null) return { value: "", closed: false, valid: false };
    if (decoded === undefined) {
      s.pos = text.length;
      s.truncated = true;
      return { value: parts.join(""), closed: false, valid: true };
    }
    parts.push(decoded);
    i = s.pos;
    start = i;
  }
  parts.push(text.slice(start));
  s.pos = text.length;
  s.truncated = true;
  return { value: parts.join(""), closed: false, valid: true };
}

/** Attach a finished value to its parent container or to the root. */
function emit(s: State, value: unknown): boolean {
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

/** Open a container. */
function open(s: State, kind: "array" | "object"): boolean {
  const top = s.stack[s.stack.length - 1];
  if (s.stack.length === 0 ? s.hasRoot : top?.phase !== "value") return false;
  if (s.stack.length >= s.maxDepth) return false;
  s.stack.push({ kind, array: [], object: {}, phase: kind === "array" ? "value" : "key", key: "" });
  s.pos++;
  return true;
}

/** Close a container. */
function close(s: State, kind: "array" | "object"): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind !== kind) return false;
  // A closing bracket is valid after a value, or right after the opener. A
  // trailing comma is valid JSON in neither case.
  const empty = top.kind === "object" ? Object.keys(top.object).length === 0 : top.array.length === 0;
  if (top.phase === "colon") return false;
  const waiting = top.kind === "object" ? top.phase === "key" : top.phase === "value";
  if (waiting && !empty && top.phase !== "comma") return false;
  if (top.kind === "object" && top.phase === "value") return false;
  s.stack.pop();
  s.pos++;
  return emit(s, kind === "array" ? top.array : top.object);
}

const NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const NUMBER_CHARS = /^[-+0-9.eE]*$/;

/** Longest prefix of `token` that is a valid JSON number, or `undefined`. */
function validNumberPrefix(token: string): string | undefined {
  for (let end = token.length; end > 0; end--) {
    const prefix = token.slice(0, end);
    if (NUMBER.test(prefix)) return prefix;
  }
  return undefined;
}

/** Result of reading a number token. */
type TokenRead = { ok: true; value?: unknown } | { ok: false };

/** Read a number starting at `s.pos`. */
function readNumber(s: State): TokenRead {
  const { text } = s;
  let end = s.pos;
  while (end < text.length && NUMBER_CHARS.test(text.charAt(end))) end++;
  const token = text.slice(s.pos, end);
  const atEnd = end === text.length;
  s.pos = end;
  if (NUMBER.test(token)) return { ok: true, value: Number(token) };
  if (!atEnd) return { ok: false };
  s.truncated = true;
  // A token that is not a prefix of any valid number (`01`, `-.`, `1e-` is fine, `+1` is not) is malformed.
  if (!isNumberPrefix(token)) return { ok: false };
  const prefix = validNumberPrefix(token);
  return prefix === undefined ? { ok: true } : { ok: true, value: Number(prefix) };
}

/** True when `token` can be extended into a valid JSON number. */
function isNumberPrefix(token: string): boolean {
  return /^-?(?:0|[1-9][0-9]*)?(?:\.[0-9]*)?(?:[eE][+-]?[0-9]*)?$/.test(token) && token !== "" ;
}

const LITERALS: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["true", true],
  ["false", false],
  ["null", null],
]);

/** Read `true`, `false` or `null` starting at `s.pos`. */
function readLiteral(s: State): TokenRead {
  const { text } = s;
  let end = s.pos;
  while (end < text.length && text.charAt(end) >= "a" && text.charAt(end) <= "z") end++;
  const token = text.slice(s.pos, end);
  s.pos = end;
  if (LITERALS.has(token)) return { ok: true, value: LITERALS.get(token) };
  if (end !== text.length) return { ok: false };
  s.truncated = true;
  for (const [word, value] of LITERALS) {
    if (word.startsWith(token)) return { ok: true, value };
  }
  return { ok: false };
}

/** Handle a comma. */
function comma(s: State): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.phase !== "comma") return false;
  top.phase = top.kind === "array" ? "value" : "key";
  s.pos++;
  return true;
}

/** Handle a colon. */
function colon(s: State): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind !== "object" || top.phase !== "colon") return false;
  top.phase = "value";
  s.pos++;
  return true;
}

/** Handle a quote: an object key, or a string value. */
function quote(s: State): boolean {
  const top = s.stack[s.stack.length - 1];
  if (top?.kind === "object" && top.phase === "key") {
    const read = readString(s);
    if (!read.valid) return false;
    if (!read.closed) return true; // a key cut off mid-way is dropped
    top.key = read.value;
    top.phase = "colon";
    return true;
  }
  const read = readString(s);
  return read.valid && emit(s, read.value);
}

/** Handle the start of a value token (number, literal). */
function token(s: State, read: (s: State) => TokenRead): boolean {
  const result = read(s);
  if (!result.ok) return false;
  if (!("value" in result)) return true; // incomplete token with no usable prefix: dropped
  return emit(s, result.value);
}

/** Process the next non-space character. Returns false on malformed input. */
function step(s: State): boolean {
  const c = s.text.charCodeAt(s.pos);
  switch (c) {
    case Ch.LBrace:
      return open(s, "object");
    case Ch.LBracket:
      return open(s, "array");
    case Ch.RBrace:
      return close(s, "object");
    case Ch.RBracket:
      return close(s, "array");
    case Ch.Comma:
      return comma(s);
    case Ch.Colon:
      return colon(s);
    case Ch.Quote:
      return quote(s);
    default:
      break;
  }
  if (c === Ch.Minus || isDigit(c)) return token(s, readNumber);
  if (c >= 0x61 && c <= 0x7a) return token(s, readLiteral);
  return false;
}

/** Close every open container at end of input and attach it to its parent. */
function closeOpen(s: State): void {
  let top = s.stack.pop();
  while (top !== undefined) {
    const value = top.kind === "array" ? top.array : top.object;
    const parent = s.stack.pop();
    if (parent === undefined) {
      s.root = value;
      s.hasRoot = true;
      return;
    }
    if (parent.kind === "array") parent.array.push(value);
    else Object.defineProperty(parent.object, parent.key, { value, enumerable: true, writable: true, configurable: true });
    // The parent now holds this container, but it is still open itself.
    top = parent;
  }
}

/**
 * Parse JSON that may be cut off, as streamed tool-call `arguments` are.
 *
 * Accepts complete JSON exactly as `JSON.parse` does, and also incomplete
 * input: unclosed objects, arrays and strings, a trailing comma, a dangling
 * key or colon, and a number, `true`, `false` or `null` cut short. A partial
 * string keeps the characters decoded so far and drops an incomplete escape
 * at its end. A partial number keeps its longest valid prefix (`1.` and
 * `1e` give `1`); a bare `-` is dropped. A partial `tru` gives `true`.
 * A dangling key, or a key with a colon but no value, is dropped.
 *
 * `complete` is `true` only when the input is one whole valid JSON value.
 * Malformed input (for example `{"a":1} x`, `[1,,2]`, a bad escape, or a
 * raw control character in a string), empty or whitespace-only input, input
 * over `maxLength`, and nesting deeper than `maxDepth` return
 * `{ ok: false }`. The function never throws.
 *
 * Keys named `__proto__`, `constructor` and `prototype` become ordinary own
 * properties, as with `JSON.parse`; nothing is written to a prototype.
 *
 * @param text - The JSON text received so far.
 * @param options - Depth and size limits.
 */
export function parsePartialJson(text: string, options: PartialJsonOptions = {}): PartialJsonResult {
  try {
    return parseInner(text, options);
  } catch {
    // Defensive: the contract is that this function never throws, whatever the input.
    return FAIL;
  }
}

function parseInner(text: string, options: PartialJsonOptions): PartialJsonResult {
  if (typeof text !== "string") return FAIL;
  const maxDepth = readLimit(options.maxDepth, DEFAULT_MAX_DEPTH, MAX_DEPTH_LIMIT);
  const maxLength = readLimit(options.maxLength, DEFAULT_MAX_LENGTH, Number.MAX_SAFE_INTEGER);
  if (maxDepth === undefined || maxLength === undefined || text.length > maxLength) return FAIL;
  const s: State = {
    text,
    pos: 0,
    stack: [],
    maxDepth,
    root: undefined,
    hasRoot: false,
    rootDone: false,
    truncated: false,
  };
  for (;;) {
    skipSpace(s);
    if (s.pos >= text.length) break;
    if (s.rootDone) return FAIL; // trailing content after the root value
    if (!step(s)) return FAIL;
  }
  if (s.rootDone) return { ok: true, value: s.root, complete: !s.truncated };
  if (s.stack.length === 0) return FAIL; // nothing readable: empty, or a dropped partial token at the root
  closeOpen(s);
  return { ok: true, value: s.root, complete: false };
}

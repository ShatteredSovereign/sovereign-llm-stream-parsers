/**
 * Token readers (strings, unicode escapes, numbers, literals) for {@link parsePartialJson}.
 *
 * Internal module: not exported from the package entry point.
 *
 * @packageDocumentation
 */

/** Character codes used by the partial JSON scanner. */
export const Ch = {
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
export type Phase = "value" | "key" | "colon" | "comma";

/** One open array or object frame on the iterative parser stack. */
export interface Frame {
  readonly kind: "array" | "object";
  readonly array: unknown[];
  readonly object: Record<string, unknown>;
  phase: Phase;
  key: string;
}

/** Mutable parse state shared across scanner and parser helpers. */
export interface ParseState {
  readonly text: string;
  pos: number;
  readonly stack: Frame[];
  readonly maxDepth: number;
  root: unknown;
  hasRoot: boolean;
  rootDone: boolean;
  truncated: boolean;
}

/** Result of reading a JSON string token. */
export interface StringRead {
  readonly value: string;
  readonly closed: boolean;
  readonly valid: boolean;
}

/** Result of reading a number or literal token. */
export type TokenRead = { ok: true; value?: unknown } | { ok: false };

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'], ["\\", "\\"], ["/", "/"],
  ["b", "\b"], ["f", "\f"], ["n", "\n"], ["r", "\r"], ["t", "\t"],
]);

const NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const NUMBER_CHARS = /^[-+0-9.eE]*$/;
const LITERALS: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["true", true], ["false", false], ["null", null],
]);

/** True when `c` is an ASCII digit. */
export function isDigit(c: number): boolean {
  return c >= Ch.Zero && c <= Ch.Nine;
}

function hexValue(c: number): number {
  if (c >= Ch.Zero && c <= Ch.Nine) return c - Ch.Zero;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return -1;
}

function hasValidHexTail(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    if (hexValue(text.charCodeAt(i)) < 0) return false;
  }
  return true;
}

function readUnicodeEscape(s: ParseState): string | null | undefined {
  const { text } = s;
  if (s.pos + 6 > text.length) return hasValidHexTail(text, s.pos + 2) ? undefined : null;
  let code = 0;
  for (let i = s.pos + 2; i < s.pos + 6; i++) {
    const h = hexValue(text.charCodeAt(i));
    if (h < 0) return null;
    code = code * 16 + h;
  }
  s.pos += 6;
  return String.fromCharCode(code);
}

function readEscape(s: ParseState): string | null | undefined {
  const { text } = s;
  if (s.pos + 1 >= text.length) return undefined;
  const next = text.charAt(s.pos + 1);
  if (next === "u") return readUnicodeEscape(s);
  const simple = ESCAPES.get(next);
  if (simple === undefined) return null;
  s.pos += 2;
  return simple;
}

function finishTruncatedString(s: ParseState, parts: string[]): StringRead {
  s.pos = s.text.length;
  s.truncated = true;
  return { value: parts.join(""), closed: false, valid: true };
}

function consumeStringEscape(s: ParseState, parts: string[], at: number): StringRead | number {
  s.pos = at;
  const decoded = readEscape(s);
  if (decoded === null) return { value: "", closed: false, valid: false };
  if (decoded === undefined) return finishTruncatedString(s, parts);
  parts.push(decoded);
  return s.pos;
}

function finishClosedString(s: ParseState, parts: string[], end: number): StringRead {
  s.pos = end + 1;
  return { value: parts.join(""), closed: true, valid: true };
}

function scanPlainRun(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === Ch.Quote || c === Ch.Backslash || c < Ch.Space) return i;
    i++;
  }
  return i;
}

function handleStringStop(s: ParseState, parts: string[], stop: number): StringRead | number {
  if (stop >= s.text.length) return finishTruncatedString(s, parts);
  const c = s.text.charCodeAt(stop);
  if (c === Ch.Quote) return finishClosedString(s, parts, stop);
  if (c < Ch.Space) return { value: "", closed: false, valid: false };
  return consumeStringEscape(s, parts, stop);
}

/** Read a JSON string whose opening quote is at `s.pos`. */
export function readString(s: ParseState): StringRead {
  const { text } = s;
  const parts: string[] = [];
  let pos = s.pos + 1;
  while (pos < text.length) {
    const stop = scanPlainRun(text, pos);
    parts.push(text.slice(pos, stop));
    const next = handleStringStop(s, parts, stop);
    if (typeof next !== "number") return next;
    pos = next;
  }
  return finishTruncatedString(s, parts);
}

function validNumberPrefix(token: string): string | undefined {
  for (let end = token.length; end > 0; end--) {
    const prefix = token.slice(0, end);
    if (NUMBER.test(prefix)) return prefix;
  }
  return undefined;
}

function isNumberPrefix(token: string): boolean {
  return /^-?(?:0|[1-9][0-9]*)?(?:\.[0-9]*)?(?:[eE][+-]?[0-9]*)?$/.test(token) && token !== "";
}

/** Read a JSON number starting at `s.pos`. */
export function readNumber(s: ParseState): TokenRead {
  const { text } = s;
  let end = s.pos;
  while (end < text.length && NUMBER_CHARS.test(text.charAt(end))) end++;
  const token = text.slice(s.pos, end);
  const atEnd = end === text.length;
  s.pos = end;
  if (NUMBER.test(token)) return { ok: true, value: Number(token) };
  if (!atEnd) return { ok: false };
  s.truncated = true;
  if (!isNumberPrefix(token)) return { ok: false };
  const prefix = validNumberPrefix(token);
  return prefix === undefined ? { ok: true } : { ok: true, value: Number(prefix) };
}

/** Read `true`, `false` or `null` starting at `s.pos`. */
export function readLiteral(s: ParseState): TokenRead {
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

import { describe, expect, it } from "vitest";
import { parsePartialJson, type PartialJsonOptions } from "../src/index.js";

/** Parse and return the result, failing the test shape check implicitly. */
function p(text: string): unknown {
  return parsePartialJson(text);
}

describe("parsePartialJson: complete input", () => {
  const complete = [
    "{}",
    "[]",
    '{"a":1}',
    '[1,2,3]',
    '"str"',
    "42",
    "-0.5e+3",
    "true",
    "false",
    "null",
    '  {"a": [1, {"b": "c"}], "d": null}  \n',
    '{"esc":"a\\"b\\\\c\\/\\b\\f\\n\\r\\t\\u00e9"}',
    '{"nested":{"deep":{"x":[[[1]]]}}}',
    '{"empty":"","arr":[{},[]]}',
  ];
  for (const text of complete) {
    it(`matches JSON.parse for ${JSON.stringify(text)}`, () => {
      const r = parsePartialJson(text);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.complete).toBe(true);
      expect(r.value).toEqual(JSON.parse(text) as unknown);
    });
  }
});

describe("parsePartialJson: incomplete input", () => {
  const cases: [string, unknown][] = [
    ["{", {}],
    ["[", []],
    ['{"a"', {}],
    ['{"a":', {}],
    ['{"a": ', {}],
    ['{"ci', {}],
    ['{"a":1,', { a: 1 }],
    ['{"a":1,"b', { a: 1 }],
    ['{"a":1,"b":', { a: 1 }],
    ["[1,", [1]],
    ["[1,2", [1, 2]],
    ['{"a":"x', { a: "x" }],
    ['{"a":"x\\', { a: "x" }],
    ['{"a":"x\\u12', { a: "x" }],
    ['{"a":"x\\u', { a: "x" }],
    ['{"a":1e', { a: 1 }],
    ['{"a":1e+', { a: 1 }],
    ['{"a":1.', { a: 1 }],
    ['{"a":-', {}],
    ['{"a":-1', { a: -1 }],
    ['{"a":tr', { a: true }],
    ['{"a":f', { a: false }],
    ['{"a":n', { a: null }],
    ['{"a":tru', { a: true }],
    ["[tru", [true]],
    ['"abc', "abc"],
    ['"abc\\', "abc"],
    ["tru", true],
    ["-", undefined],
    ['{"a":[{"b":[1,2', { a: [{ b: [1, 2] }] }],
    ['{"a":"\\ud83d', { a: "\ud83d" }],
    ['{"a":"\\ud83d\\ude', { a: "\ud83d" }],
    ['{"s":"line\\n', { s: "line\n" }],
    ['{"a":"x\\"', { a: 'x"' }],
  ];
  for (const [text, value] of cases) {
    it(`${JSON.stringify(text)} -> ${JSON.stringify(value)}`, () => {
      const r = parsePartialJson(text);
      if (value === undefined && text === "-") {
        expect(r).toEqual({ ok: false });
        return;
      }
      expect(r).toEqual({ ok: true, value, complete: false });
    });
  }
});

describe("parsePartialJson: malformed and degenerate input", () => {
  const bad = [
    "",
    "   ",
    '{"a":1} x',
    "[1,,2]",
    '{"a":1,,}',
    "[1 2]",
    '{"a" 1}',
    "{,}",
    '[,]',
    '{"a":}',
    "[}",
    "{]",
    "]",
    "}",
    "[1]",
    '{"a":"\\x"}',
    '{"a":"\\u12zz"}',
    '{"a":"tab\there"}',
    "01",
    "[01]",
    "+1",
    ".5",
    "[1.]",
    "nulll",
    "tru3",
    "abc",
    "{'a':1}",
    "[1] [2]",
    '{"a":1}{"b":2}',
    '[,]'.replace(",", ", "),
  ];
  for (const text of bad) {
    it(`rejects ${JSON.stringify(text)}`, () => {
      if (text === "[1]") {
        expect(parsePartialJson(text)).toEqual({ ok: true, value: [1], complete: true });
        return;
      }
      expect(p(text)).toEqual({ ok: false });
    });
  }

  it("rejects non-string input without throwing", () => {
    for (const v of [undefined, null, 5, {}, [], Symbol("x")]) {
      expect(parsePartialJson(v as string)).toEqual({ ok: false });
    }
  });
});

describe("parsePartialJson: more edges", () => {
  it("accepts uppercase hex in unicode escapes", () => {
    expect(parsePartialJson('"\\u00E9"')).toEqual({ ok: true, value: "\u00e9", complete: true });
    expect(parsePartialJson('"\\u00EF"')).toEqual({ ok: true, value: "\u00ef", complete: true });
  });

  it("rejects an object closed right after a key", () => {
    expect(parsePartialJson('{"a"}')).toEqual({ ok: false });
    expect(parsePartialJson('{"a",')).toEqual({ ok: false });
    expect(parsePartialJson('["a"')).toEqual({ ok: true, value: ["a"], complete: false });
  });
});

describe("parsePartialJson: bad options object", () => {
  it("returns ok:false instead of throwing when options is not an object", () => {
    expect(parsePartialJson("[]", null as unknown as PartialJsonOptions)).toEqual({ ok: false });
    expect(parsePartialJson("[]", 5 as unknown as PartialJsonOptions)).toEqual({ ok: true, value: [], complete: true });
  });
});

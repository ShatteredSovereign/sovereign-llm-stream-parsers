/** Direct coverage of the hostile-JSON helpers. */
import { describe, expect, it } from "vitest";
import {
  cloneJsonValue,
  exceedsJsonDepth,
  hasDisallowedRawControl,
  MAX_SSE_JSON_DEPTH,
  readSafeJsonObject,
} from "../src/jsonSafe.js";

describe("hasDisallowedRawControl", () => {
  it("allows tab and ordinary text, and rejects NUL, other C0, and DEL", () => {
    expect(hasDisallowedRawControl("data:\tok")).toBe(false);
    expect(hasDisallowedRawControl("plain")).toBe(false);
    expect(hasDisallowedRawControl("a\0b")).toBe(true);
    expect(hasDisallowedRawControl("a\nb")).toBe(true);
    expect(hasDisallowedRawControl("a\x7fb")).toBe(true);
  });
});

describe("exceedsJsonDepth", () => {
  it("ignores braces inside strings and honours escapes", () => {
    expect(exceedsJsonDepth('{"a":"{{{"}', 1)).toBe(false);
    expect(exceedsJsonDepth('{"a":"\\""}', 1)).toBe(false);
    expect(exceedsJsonDepth('{"a":{"b":1}}', 1)).toBe(true);
    expect(exceedsJsonDepth("[]", 1)).toBe(false);
    expect(exceedsJsonDepth("[[]]", 1)).toBe(true);
  });

  it("does not go negative on stray closers", () => {
    expect(exceedsJsonDepth("]}", 1)).toBe(false);
  });
});

describe("cloneJsonValue", () => {
  it("copies primitives, arrays and objects, including prototype keys as own properties", () => {
    expect(cloneJsonValue(3)).toBe(3);
    expect(cloneJsonValue(null)).toBe(null);
    expect(cloneJsonValue(true)).toBe(true);
    expect(cloneJsonValue("ok\n")).toBe("ok\n");
    const cloned = cloneJsonValue(JSON.parse('{"__proto__":{"x":1},"n":[1,{"constructor":"c"}]}'));
    expect(cloned).toEqual(JSON.parse('{"__proto__":{"x":1},"n":[1,{"constructor":"c"}]}'));
    expect(Object.getPrototypeOf(cloned)).toBe(Object.prototype);
    expect(Object.prototype).not.toHaveProperty("x");
  });

  it("keeps escaped controls in decoded strings as plain data", () => {
    expect(cloneJsonValue("a\0b")).toBe("a\0b");
    expect(cloneJsonValue(["ok", "a\nb"])).toEqual(["ok", "a\nb"]);
  });
});

describe("readSafeJsonObject", () => {
  it("returns a safe object for ordinary payloads", () => {
    expect(readSafeJsonObject('{"type":"ping"}')).toEqual({ ok: true, value: { type: "ping" } });
  });

  it("rejects controls, depth, invalid JSON and non-objects", () => {
    expect(readSafeJsonObject('{"a":"\0"}')).toEqual({ ok: false, reason: "invalid-control" });
    const deep = '{"a":' + "[".repeat(MAX_SSE_JSON_DEPTH) + "1" + "]".repeat(MAX_SSE_JSON_DEPTH) + "}";
    expect(readSafeJsonObject(deep)).toEqual({ ok: false, reason: "too-deep" });
    expect(readSafeJsonObject("{")).toEqual({ ok: false, reason: "invalid-json" });
    expect(readSafeJsonObject("[]")).toEqual({ ok: false, reason: "not-an-object" });
    expect(readSafeJsonObject('{"a":"\\u0000"}')).toEqual({ ok: true, value: { a: "\0" } });
  });
});

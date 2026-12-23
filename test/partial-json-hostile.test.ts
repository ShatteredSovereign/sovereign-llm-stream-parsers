import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeScaling, HOSTILE_CEILING_MS, linearRatioLimit, measureScaling, } from "./helpers/timing.js";
import {
  accumulateAnthropicToolUse,
  accumulateToolCallDelta,
  flushAnthropicSse,
  flushOpenAiSse,
  parseAnthropicSseChunk,
  parseOpenAiSseChunk,
  parsePartialJson,
  type AccumulatedAnthropicToolUse,
  type AccumulatedToolCall,
} from "../src/index.js";

const liveDir = join(import.meta.dirname, "fixtures", "live");

/**
 * Rebuild every tool-call argument string in the recorded live streams with the
 * library's own accumulators, so each payload is one whole call's arguments.
 */
function liveArgumentPayloads(): string[] {
  const out: string[] = [];
  for (const file of readdirSync(liveDir)) {
    const data = new Uint8Array(readFileSync(join(liveDir, file)));
    const decoder = new TextDecoder();
    if (file.startsWith("anthropic")) {
      const parsed = parseAnthropicSseChunk(data, "", decoder);
      const blocks = new Map<number, AccumulatedAnthropicToolUse>();
      for (const event of [...parsed.events, ...flushAnthropicSse(parsed.newBuf, decoder)]) {
        accumulateAnthropicToolUse(blocks, event);
      }
      for (const block of blocks.values()) if (block.arguments !== "") out.push(block.arguments);
    } else {
      const parsed = parseOpenAiSseChunk(data, "", decoder);
      const calls = new Map<number, AccumulatedToolCall>();
      for (const event of [...parsed.events, ...flushOpenAiSse(parsed.newBuf, decoder)]) {
        if (event.type === "tool_call") accumulateToolCallDelta(calls, event);
      }
      for (const call of calls.values()) if (call.arguments !== "") out.push(call.arguments);
    }
  }
  return out;
}

const SYNTHETIC = [
  JSON.stringify({
    city: "S\u00e3o Paulo",
    days: [1, 2, 3],
    opts: { deep: { flag: true, none: null } },
    ratio: -0.25e2,
    note: 'quote " and slash \\ and emoji \u{1f600}',
  }),
  '[{"id":1,"tags":["a","b"]},{"id":2,"tags":[]}]',
  JSON.stringify({ text: "tab\there\nnewline", u: "\u0000\u001f", mixed: [{ a: [true, false, null] }] }),
  '{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}}}',
  '{"a":[1,{"b":"c\\u00e9"},[],{}],"n":-0.5e-3,"t":true,"f":false,"z":null}',
];

describe("parsePartialJson: every prefix of real payloads", () => {
  const live = liveArgumentPayloads();
  const payloads = [...new Set([...live, ...SYNTHETIC])];

  it("has recorded tool-call arguments to fuzz", () => {
    expect(live.length).toBeGreaterThanOrEqual(10);
  });

  it("never throws, and agrees with JSON.parse wherever a prefix is complete JSON", () => {
    let prefixes = 0;
    let partialOk = 0;
    for (const payload of payloads) {
      const full = JSON.parse(payload) as unknown;
      for (let end = 0; end <= payload.length; end++) {
        const prefix = payload.slice(0, end);
        prefixes++;
        const r = parsePartialJson(prefix);
        let whole: { ok: boolean; value?: unknown };
        try {
          whole = { ok: true, value: JSON.parse(prefix) as unknown };
        } catch {
          whole = { ok: false };
        }
        if (whole.ok) {
          expect(r, JSON.stringify(prefix)).toEqual({ ok: true, value: whole.value, complete: true });
        } else if (r.ok) {
          partialOk++;
          expect(r.complete, JSON.stringify(prefix)).toBe(false);
          // Whatever came back must itself be valid JSON data.
          expect(() => JSON.stringify(r.value)).not.toThrow();
        }
        if (end === payload.length) expect(r).toEqual({ ok: true, value: full, complete: true });
      }
    }
    expect(prefixes).toBeGreaterThan(500);
    expect(partialOk).toBeGreaterThan(300);
  })
});

describe("parsePartialJson: hostile input", () => {
  it("rejects 10,000 nested arrays or objects without a stack overflow, quickly", () => {
    // The depth cap rejects deep nesting, so the work stays bounded however deep the input is.
    // Timing compares 4x the input with the input (helpers/timing.ts) instead of a wall-clock
    // budget, which a busy machine can miss even when the code is linear.
    for (const ch of ["[", "{"]) {
      const close = ch === "[" ? "]" : "}";
      const runBoth = (n: number) => (): void => {
        expect(parsePartialJson(ch.repeat(n))).toEqual({ ok: false });
        expect(parsePartialJson(ch.repeat(n) + close.repeat(n))).toEqual({ ok: false });
      };
      const scaling = measureScaling(runBoth(2_500), runBoth(10_000));
      expect(scaling.ratio, ch + ": " + describeScaling(scaling)).toBeLessThan(linearRatioLimit(4));
      expect(scaling.largeMs).toBeLessThan(HOSTILE_CEILING_MS);
    }
  });

  it("accepts nesting up to the depth cap and rejects one level more", () => {
    const nest = (n: number): string => "[".repeat(n) + "]".repeat(n);
    const braces = (n: number): string => '{"a":'.repeat(n) + "1" + "}".repeat(n);
    expect(parsePartialJson(nest(64))).toMatchObject({ ok: true, complete: true });
    expect(parsePartialJson("[".repeat(64))).toMatchObject({ ok: true, complete: false });
    expect(parsePartialJson(braces(64))).toMatchObject({ ok: true, complete: true });
    expect(parsePartialJson(nest(65))).toEqual({ ok: false });
    expect(parsePartialJson(braces(65))).toEqual({ ok: false });
    expect(parsePartialJson("{" .repeat(65))).toEqual({ ok: false });
    expect(parsePartialJson(nest(65), { maxDepth: 65 })).toMatchObject({ ok: true });
    expect(parsePartialJson(nest(3), { maxDepth: 2 })).toEqual({ ok: false });
    expect(parsePartialJson(nest(1000), { maxDepth: 1000 })).toMatchObject({ ok: true });
  });

  it("rejects invalid limits", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, 1001, Number.POSITIVE_INFINITY]) {
      expect(parsePartialJson("[]", { maxDepth: bad })).toEqual({ ok: false });
    }
    for (const bad of [0, -1, 2.5, Number.NaN]) {
      expect(parsePartialJson("[]", { maxLength: bad })).toEqual({ ok: false });
    }
  });

  it("enforces the size cap", () => {
    expect(parsePartialJson('["abcdef"]', { maxLength: 5 })).toEqual({ ok: false });
    expect(parsePartialJson('["abcdef"]', { maxLength: 10 })).toMatchObject({ ok: true });
    // Over the size cap (8 MiB), the input is refused by its length before it is parsed.
    // Both sizes are over the cap, so both take the same early exit.
    const hugeOf = (bytes: number): string => '{"a":"' + "x".repeat(bytes);
    const scaling = measureScaling(
      () => { expect(parsePartialJson(hugeOf(9 * 1024 * 1024))).toEqual({ ok: false }); },
      () => { expect(parsePartialJson(hugeOf(36 * 1024 * 1024))).toEqual({ ok: false }); },
    );
    expect(scaling.ratio, describeScaling(scaling)).toBeLessThan(linearRatioLimit(4));
    expect(scaling.largeMs).toBeLessThan(HOSTILE_CEILING_MS);
  });

  it("handles a large valid document and a large partial string in reasonable time", () => {
    const doc = (items: number): string =>
      JSON.stringify({ items: Array.from({ length: items }, (_, i) => ({ i, s: "value " + String(i) })) });
    const parseBoth = (big: string) => (): void => {
      expect(parsePartialJson(big)).toMatchObject({ ok: true, complete: true });
      expect(parsePartialJson(big.slice(0, big.length - 10))).toMatchObject({ ok: true, complete: false });
    };
    const big = doc(50_000);
    const scaling = measureScaling(parseBoth(doc(12_500)), parseBoth(big));
    expect(scaling.ratio, describeScaling(scaling)).toBeLessThan(linearRatioLimit(4));
    expect(scaling.largeMs).toBeLessThan(HOSTILE_CEILING_MS);
    process.stdout.write("partial-json big doc bytes=" + String(big.length) + " ms=" + scaling.largeMs.toFixed(1) + "\n");
  });

  it("scales linearly on long strings and long arrays", () => {
    const time = (text: string): number => {
      const start = performance.now();
      parsePartialJson(text);
      return performance.now() - start;
    };
    const small = "[" + "1,".repeat(50_000) + "1]";
    const large = "[" + "1,".repeat(200_000) + "1]";
    time(small);
    const t1 = time(small);
    const t2 = time(large);
    process.stdout.write("partial-json scaling t1=" + t1.toFixed(1) + " t2=" + t2.toFixed(1) + "\n");
    expect(t2).toBeLessThan(Math.max(50, t1 * 12));
  });

  it("keeps prototype-pollution keys as own properties and pollutes nothing", () => {
    for (const text of [
      '{"__proto__":{"polluted":"yes"}}',
      '{"__proto__":{"polluted":"yes"}',
      '{"constructor":{"prototype":{"polluted":"yes"}}}',
      '{"a":{"__proto__":{"polluted":"yes"}}}',
      '{"__proto__":',
      '[{"__proto__":{"polluted":"yes"}}',
      '{"__proto__":{"polluted":"yes"},"x":{"__proto__"',
    ]) {
      const r = parsePartialJson(text);
      expect(r.ok, text).toBe(true);
    }
    const r = parsePartialJson('{"__proto__":{"polluted":"yes"}}');
    if (r.ok) {
      const v = r.value as object;
      expect(Object.prototype.hasOwnProperty.call(v, "__proto__")).toBe(true);
      expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    }
    const nested = parsePartialJson('[{"__proto__":{"polluted":"yes"}}');
    if (nested.ok) {
      const first = (nested.value as object[])[0] as object;
      expect(Object.prototype.hasOwnProperty.call(first, "__proto__")).toBe(true);
    }
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("handles lone surrogates, control characters and odd escapes", () => {
    expect(parsePartialJson('"\\ud800"')).toEqual({ ok: true, value: "\ud800", complete: true });
    expect(parsePartialJson('"\\udc00x')).toEqual({ ok: true, value: "\udc00x", complete: false });
    expect(parsePartialJson('"raw \u0000"')).toEqual({ ok: false });
    expect(parsePartialJson('"a\u0001b"')).toEqual({ ok: false });
    expect(parsePartialJson('"\\ud83d\\ude00"')).toEqual({ ok: true, value: "\ud83d\ude00", complete: true });
  });

  it("rejects invalid numbers and keeps numeric prefixes only at the end", () => {
    expect(parsePartialJson("1e")).toEqual({ ok: true, value: 1, complete: false });
    expect(parsePartialJson("1.")).toEqual({ ok: true, value: 1, complete: false });
    expect(parsePartialJson("-")).toEqual({ ok: false });
    expect(parsePartialJson("-1e-")).toEqual({ ok: true, value: -1, complete: false });
    expect(parsePartialJson("[1e-]")).toEqual({ ok: false });
    expect(parsePartialJson("[1e-")).toEqual({ ok: true, value: [1], complete: false });
    expect(parsePartialJson("[.5")).toEqual({ ok: false });
    expect(parsePartialJson("[1+]")).toEqual({ ok: false });
    expect(parsePartialJson("[01")).toEqual({ ok: false });
    expect(parsePartialJson("[1e2")).toEqual({ ok: true, value: [100], complete: false });
    expect(parsePartialJson('{"a":0')).toEqual({ ok: true, value: { a: 0 }, complete: false });
    expect(parsePartialJson("1e999")).toEqual({ ok: true, value: Number.POSITIVE_INFINITY, complete: true });
  });

  it("drops partial literals that match nothing and rejects unknown words", () => {
    expect(parsePartialJson("[tx")).toEqual({ ok: false });
    expect(parsePartialJson("[t,")).toEqual({ ok: false });
    expect(parsePartialJson('{"a":fa')).toEqual({ ok: true, value: { a: false }, complete: false });
    expect(parsePartialJson('{"a":nul')).toEqual({ ok: true, value: { a: null }, complete: false });
  });

  it("rejects malformed escapes and accepts valid ones", () => {
    expect(parsePartialJson('"\\u12zz')).toEqual({ ok: false });
    expect(parsePartialJson('"\\q')).toEqual({ ok: false });
    expect(parsePartialJson('"\\u0041"')).toEqual({ ok: true, value: "A", complete: true });
    expect(parsePartialJson('"\\u00"')).toEqual({ ok: false });
    expect(parsePartialJson('{"k\\')).toEqual({ ok: true, value: {}, complete: false });
    expect(parsePartialJson('{"k\\q":1}')).toEqual({ ok: false });
    expect(parsePartialJson('{"k":"v\\u12zz"}')).toEqual({ ok: false });
  });

  it("rejects a trailing comma before a closing bracket, as JSON.parse does, but accepts one at the end of the input", () => {
    expect(parsePartialJson("[1,]")).toEqual({ ok: false });
    expect(parsePartialJson('{"a":1,}')).toEqual({ ok: false });
    expect(parsePartialJson("[1,")).toEqual({ ok: true, value: [1], complete: false });
    expect(parsePartialJson("[,]")).toEqual({ ok: false });
    expect(parsePartialJson("[]")).toEqual({ ok: true, value: [], complete: true });
    expect(parsePartialJson("{}")).toEqual({ ok: true, value: {}, complete: true });
    expect(parsePartialJson("[[]]")).toEqual({ ok: true, value: [[]], complete: true });
  });

  it("duplicate keys: the last one wins, as in JSON.parse", () => {
    expect(parsePartialJson('{"a":1,"a":2}')).toEqual({ ok: true, value: { a: 2 }, complete: true });
  });

  it("random garbage never throws", () => {
    let seed = 12345;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const alphabet = '{}[]",:\\0123456789.eE+-trufalsn \n\t\u0000\ud800';
    for (let i = 0; i < 5000; i++) {
      let text = "";
      const len = Math.floor(rand() * 40);
      for (let j = 0; j < len; j++) text += alphabet.charAt(Math.floor(rand() * alphabet.length));
      const r = parsePartialJson(text);
      expect(typeof r.ok).toBe("boolean");
    }
  });
});

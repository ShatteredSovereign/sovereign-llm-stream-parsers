/** Many unindexed tool calls: placement must not turn quadratic enough to matter. */
import { describe, expect, it } from "vitest";
import { accumulateToolCallDelta, type AccumulatedToolCall, type SseToolCallDelta } from "../src/index.js";
import { seededRandom } from "./helpers/streams.js";

type Calls = Map<number, AccumulatedToolCall>;

/** The placement rules written the plain way, scanning the whole map each time. */
function referenceAccumulate(acc: Calls, delta: SseToolCallDelta): void {
  const key = delta.indexMissing ? referenceKey(acc, delta) : delta.index;
  let entry = acc.get(key);
  if (!entry) {
    entry = { id: delta.id || `tc_${String(key)}`, name: delta.functionName ?? "", arguments: "" };
    acc.set(key, entry);
  }
  if (delta.id) entry.id = delta.id;
  if (delta.functionName) entry.name = delta.functionName;
  if (delta.argumentsFragment) entry.arguments += delta.argumentsFragment;
}

/** Where an unindexed delta goes, found by scanning every call. */
function referenceKey(acc: Calls, delta: SseToolCallDelta): number {
  const slots = [...acc];
  const latest = slots.at(-1);
  if (!latest) return 0;
  const next = slots.reduce((n, [k]) => Math.max(n, k + 1), 0);
  if (delta.id) return slots.find(([, call]) => call.id === delta.id)?.[0] ?? next;
  return delta.functionName && latest[1].name !== "" ? next : latest[0];
}

/** A random delta: indexed or not, with or without an id from a small pool, a name and a fragment. */
function randomDelta(next: () => number): SseToolCallDelta {
  const pick = (n: number): number => Math.floor(next() * n);
  const delta: SseToolCallDelta = { type: "tool_call", index: pick(3) };
  if (next() < 0.7) delta.indexMissing = true;
  if (next() < 0.4) delta.id = `id${String(pick(5))}`;
  if (next() < 0.4) delta.functionName = `fn${String(pick(3))}`;
  if (next() < 0.8) delta.argumentsFragment = String(pick(10));
  return delta;
}

describe("unindexed tool call accumulation at scale", () => {
  it("places 20,000 distinct calls, each in three fragments, within a generous time budget", () => {
    const acc = new Map<number, AccumulatedToolCall>();
    const started = performance.now();
    for (let i = 0; i < 20_000; i++) {
      const id = `function-call-${String(i)}`;
      accumulateToolCallDelta(acc, { type: "tool_call", index: 0, indexMissing: true, id, functionName: "f", argumentsFragment: "{" });
      accumulateToolCallDelta(acc, { type: "tool_call", index: 0, indexMissing: true, argumentsFragment: '"a":1' });
      accumulateToolCallDelta(acc, { type: "tool_call", index: 0, indexMissing: true, id, argumentsFragment: "}" });
    }
    const elapsed = performance.now() - started;
    expect(acc.size).toBe(20_000);
    expect(acc.get(19_999)).toEqual({ id: "function-call-19999", name: "f", arguments: '{"a":1}' });
    expect(elapsed).toBeLessThan(3000);
  });

  it("matches a plain scanning implementation on 300 random delta sequences", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = seededRandom(seed);
      const fast: Calls = new Map();
      const plain: Calls = new Map();
      for (let i = 0; i < 40; i++) {
        const delta = randomDelta(next);
        accumulateToolCallDelta(fast, delta);
        referenceAccumulate(plain, delta);
      }
      expect([...fast]).toEqual([...plain]);
    }
  });

  it("stays correct when the caller edits the map between calls", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = seededRandom(seed);
      const fast: Calls = new Map();
      const plain: Calls = new Map();
      for (let i = 0; i < 40; i++) {
        const delta = randomDelta(next);
        if (next() < 0.15 && fast.size > 0) {
          const victim = [...fast.keys()][Math.floor(next() * fast.size)]!;
          fast.delete(victim);
          plain.delete(victim);
        }
        accumulateToolCallDelta(fast, delta);
        referenceAccumulate(plain, delta);
      }
      expect([...fast]).toEqual([...plain]);
    }
  });
});

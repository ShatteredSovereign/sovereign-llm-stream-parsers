/**
 * Renders results.json (from scripts/benchmark.mjs) as report.md.
 * Every number in the report is read from the results object; only the prose is written by hand.
 */

const fmt = (n) => n.toLocaleString("en-US");

function failCell(t) {
  if (t === undefined) return "n/a";
  return t.fail === 0 ? "0" : fmt(t.fail) + (t.threw ? " (" + fmt(t.threw) + " crashed)" : "");
}

function correctnessTable(results, baseline) {
  const hasBase = baseline !== undefined;
  const head = ["Case", "Runs", ...(hasBase ? ["Library, " + baseline.environment.label + " (before)"] : []), "Library, " + results.environment.label + (hasBase ? " (after)" : ""), "Naive buffered split", "Naive per-chunk split"];
  const lines = ["| " + head.join(" | ") + " |", "| " + head.map((_, i) => (i === 0 ? "---" : "---:")).join(" | ") + " |"];
  for (const c of results.cases) {
    const base = hasBase ? baseline.cases.find((b) => b.id === c.id) : undefined;
    const row = [c.title, fmt(c.total), ...(hasBase ? [failCell(base?.tally.lib)] : []), failCell(c.tally.lib), failCell(c.tally.naiveBuffered), failCell(c.tally.naiveChunk)];
    lines.push("| " + row.join(" | ") + " |");
  }
  return lines.join("\n");
}

function caseList(results) {
  return results.cases.map((c) => "- **" + c.title + ".** " + c.what + "." + (c.notes.length ? " " + c.notes.join(" ") : "")).join("\n");
}

function throughputTable(results, baseline) {
  const head = ["Stream", "Chunk size", "Implementation", ...(baseline ? ["MB/s before (" + baseline.environment.label + ")"] : []), baseline ? "MB/s after" : "MB/s", "Events/s"];
  const lines = ["| " + head.join(" | ") + " |", "| " + head.map((_, i) => (i < 3 ? "---" : "---:")).join(" | ") + " |"];
  for (const r of results.throughput) {
    const name = r.impl === "lib" ? "sovereign-llm-stream-parsers" : "naive buffered split";
    const base = baseline?.throughput.find((b) => b.impl === r.impl && b.stream === r.stream && b.chunkSize === r.chunkSize);
    const before = baseline ? [r.impl === "lib" && base ? String(base.mbPerSec) : "n/a"] : [];
    lines.push("| " + [r.stream, fmt(r.chunkSize) + " B", name, ...before, r.mbPerSec, fmt(r.eventsPerSec)].join(" | ") + " |");
  }
  return lines.join("\n");
}

function memorySection(results) {
  const m = results.memory;
  const n = results.noNewline;
  const out = [];
  if (m.gcAvailable) {
    out.push("Streaming " + fmt(m.totalMB) + " MB through the OpenAI parser in " + m.chunkKB + " KB chunks, events discarded as they arrive. Heap after a forced garbage collection at each 128 MB checkpoint:", "", "| Processed (MB) | Heap used (MB) | RSS (MB) |", "| ---: | ---: | ---: |");
    for (const c of m.checkpoints) out.push("| " + fmt(c.processedMB) + " | " + c.heapUsedMB + " | " + c.rssMB + " |");
    out.push("", "Heap stayed between " + m.heapMinMB + " and " + m.heapMaxMB + " MB. Growth from the first checkpoint to the last: " + m.heapGrowthFirstToLastMB + " MB.");
  } else out.push("Memory checkpoints need garbage collection control: run with node --expose-gc.");
  out.push("", "Hostile input with no newline at all: " + fmt(n.fedMB) + " MB fed in 64 KB chunks, default maxLineLength of " + fmt(n.defaultMaxLineLength) + " characters. The leftover buffer never held more than " + fmt(n.maxLeftoverChars) + " characters, the line was reported " + n.skippedReports + " time as " + n.skipReason + ", and the next well-formed line after it parsed: " + n.nextLineParsed + ". Heap used afterwards: " + n.heapUsedMB + " MB.");
  return out.join("\n");
}

function crSection(results, baseline) {
  const c = results.cases.find((x) => x.id === "framing-cr");
  if (!baseline) return "";
  const b = baseline.cases.find((x) => x.id === "framing-cr");
  return [
    "## The bug this run found",
    "",
    "The server-sent events specification ends a line with LF, CRLF or a lone CR. The parsers only split on LF, so a stream framed with lone CR produced no events at all. CRLF worked because the CR stayed on the end of the line and was trimmed.",
    "",
    "- Before (" + baseline.environment.label + "): " + fmt(b.tally.lib.fail) + " of " + fmt(b.total) + " lone-CR runs failed.",
    "- After (" + results.environment.label + "): " + fmt(c.tally.lib.fail) + " of " + fmt(c.total) + " failed.",
    "",
    "No provider API in the test corpus frames with a lone CR, so this is a spec conformance gap rather than something that bit production traffic. Proxies and some self-hosted servers are where it could. The fix is in src/framing.ts, with unit tests in test/line-endings.test.ts.",
    "",
  ].join("\n");
}

/** Build the markdown report. */
export function renderReport(results, baseline) {
  const e = results.environment;
  return [
    "# Stream stress benchmark",
    "",
    "Run on " + results.date + " against " + e.label + " (package version " + e.package + "). Node " + e.node + " on " + e.platform + ", " + e.cpus + " x " + e.cpu + ", " + e.memoryGB + " GB RAM.",
    "",
    "This report is generated by scripts/benchmark.mjs from the numbers of one run. Correctness counts are deterministic: the streams are built from fixed seeds, so you get the same counts. Throughput and memory depend on the machine.",
    "",
    "## What it does",
    "",
    "It builds synthetic OpenAI-style and Anthropic-style streams (text with emoji and CJK, one or two tool calls with JSON arguments, finish reason, usage, done) where the correct result is known in advance, then cuts and damages them in the ways networks and servers do. Each run feeds the same bytes to three readers:",
    "",
    "- **sovereign-llm-stream-parsers**: the parse and flush functions plus the tool-call accumulators, used as the README shows.",
    "- **Naive buffered split**: a streaming TextDecoder, a carried buffer, split on a blank line (the two-LF sequence), JSON.parse on each data line with no try/catch.",
    "- **Naive per-chunk split**: decode each chunk on its own, split on a blank line, JSON.parse. No buffer is carried between chunks.",
    "",
    "A run fails when the reader throws or when what it rebuilt (text, tool-call ids, names and arguments, finish reason, done) differs from what the stream carried. The naive readers are not a claim about anyone's production code. They are the two snippets that most often appear in tutorials, and the table shows where each one stops working.",
    "",
    "## Correctness: failures per case (lower is better)",
    "",
    correctnessTable(results, baseline),
    "",
    "Cases:",
    "",
    caseList(results),
    "",
    crSection(results, baseline),
    "## Throughput",
    "",
    "Median of the runs for each row (5 runs, 3 for the 1-byte rows), from a replay of a line-aligned stream held in memory, so no network or disk is involved. The naive row splits, calls JSON.parse and reads the fields it needs. It does not validate or type events, skip bad lines, bound line length or rebuild tool calls, so it shows what the library's safety costs next to the minimum.",
    "",
    throughputTable(results, baseline),
    "",
    "One " + results.hugeLine[0].payloadMB + " MB tool-call fragment on a single data line (under the default 8 MiB line limit), parsed in full: " + results.hugeLine.map((h) => "in " + fmt(h.chunkBytes) + " byte chunks, " + h.events + " event in " + h.seconds + " s").join("; ") + ".",
    "",
    "## Memory",
    "",
    memorySection(results),
    "",
    "## Limits of this benchmark",
    "",
    "- The streams are synthetic. Recorded live streams from four providers are replayed in test/live-recordings.test.ts; this benchmark adds the damage on top of generated streams.",
    "- Throughput is from one machine and one Node version. Treat the ratios as more meaningful than the absolute figures, and expect single runs on a shared machine to differ from each other by several percent.",
    "- The garbled-event case leaves tool-call start events intact, because what a reader should rebuild when a call's id and name never arrive is a design choice.",
    "- Only OpenAI-compatible and Anthropic framing are covered.",
    "",
    "## Reproduce",
    "",
    "~~~sh",
    "git clone https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers",
    "cd sovereign-llm-stream-parsers",
    "npm ci && npm run build",
    "npm run bench",
    "~~~",
    "",
    "npm run bench prints the summary. To write results.json and report.md like the ones in this folder, run node --expose-gc scripts/benchmark.mjs --out some/folder. Add --lib PATH to benchmark another build, for example an older version installed from npm, and --baseline FILE to get a before and after column. npm run bench:check runs only the correctness cases and exits 1 if the library fails any; CI runs it.",
    "",
  ].join("\n");
}

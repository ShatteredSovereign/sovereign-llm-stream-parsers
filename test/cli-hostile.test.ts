/** Built-binary CLI tests: unknown flags and trailing help/version args exit 2 with no stack. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildDist } from "./helpers/build.js";

const root = path.join(import.meta.dirname, "..");
const cli = path.join(root, "dist", "feedbackBin.js");

function run(args: string[]): { stdout: string; stderr: string; status: number | null } {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input: "", cwd: root });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

describe("CLI hostile flags against dist/feedbackBin.js", () => {
  beforeAll(() => {
    buildDist(root);
  }, 120_000);

  it.each([["--help"], ["-h"], ["help"]])("%j prints help on stdout and exits 0", (flag) => {
    const r = run([flag]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage:");
    expect(r.stderr).toBe("");
  });

  it("prints help and exits 0 when given no arguments", () => {
    const r = run([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage:");
    expect(r.stderr).toBe("");
  });

  it.each([["--version"], ["-v"]])("%s prints the version and exits 0", (flag) => {
    const r = run([flag]);
    expect(r.status).toBe(0);
    expect(r.stdout.endsWith("\n")).toBe(true);
    expect(r.stderr).toBe("");
  });

  it.each([
    ["--help", "extra"],
    ["-h", "extra"],
    ["help", "extra"],
    ["--version", "extra"],
    ["-v", "extra"],
    ["--unknown"],
    ["-x"],
    ["bogus"],
    ["feedback", "--bogus"],
    ["feedback", "--title"],
    ["feedback", "--help", "extra"],
    ["feedback", "--help", "--bug"],
    ["check-update", "--bogus"],
    ["check-update", "--help", "extra"],
    ["check-update", "--help", "--json"],
    ["update", "--nope"],
    ["update", "--help", "--dry-run"],
  ])("rejects %j with exit 2, stderr, and no stack", (...args) => {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.stderr.length).toBeGreaterThan(0);
    expect(r.stderr).not.toMatch(/\n\s+at\s+/);
    expect(r.stdout).toBe("");
  });

  it("keeps a temporary directory inside its real path", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-hostile-"));
    try {
      const real = realpathSync(dir);
      const tmpRoot = realpathSync(tmpdir());
      expect(real === tmpRoot || real.startsWith(tmpRoot + path.sep)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

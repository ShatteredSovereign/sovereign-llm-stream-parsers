/**
 * `--version` and `-v` print the version from package.json on stdout and exit 0.
 * Process-level tests build the package first and run the real command line.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const root = path.join(import.meta.dirname, "..");
const cli = path.join(root, "dist", "feedbackBin.js");
const version = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;

function run(args: string[]): { stdout: string; stderr: string; status: number | null } {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input: "", cwd: root });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

describe("command-line version", () => {
  beforeAll(() => {
    const built = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "ignore", shell: process.platform === "win32" });
    expect(built.status).toBe(0);
  }, 120_000);

  it.each(["--version", "-v"])("%s prints the package.json version and exits 0", (flag) => {
    expect(run([flag])).toEqual({ stdout: version + "\n", stderr: "", status: 0 });
  });

  it("does not treat --version with extra arguments as a version request", () => {
    const r = run(["--version", "extra"]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
  });

  it("does not treat a version flag after another command as a version request", () => {
    expect(run(["bogus", "--version"]).status).toBe(2);
  });
});

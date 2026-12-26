/** Build `dist/` with the local TypeScript compiler, without spawning npm. */
import { spawnSync } from "node:child_process";
import path from "node:path";

/** Compile the package the same way `npm run build` does. */
export function buildDist(root: string): void {
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  const built = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
    cwd: root,
    encoding: "utf8",
  });
  if (built.status !== 0) {
    throw new Error("tsc failed: " + (built.stderr || built.stdout || String(built.status)));
  }
}

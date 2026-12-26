import { describe, expect, it } from "vitest";
import { classifyRootArgv } from "../src/cliDispatch.js";

describe("classifyRootArgv", () => {
  it("routes known commands and empty argv", () => {
    expect(classifyRootArgv([])).toEqual({ kind: "help" });
    expect(classifyRootArgv(["feedback", "--help"])).toEqual({ kind: "feedback" });
    expect(classifyRootArgv(["check-update", "--json"])).toEqual({ kind: "update", command: "check-update" });
    expect(classifyRootArgv(["update"])).toEqual({ kind: "update", command: "update" });
  });

  it("accepts help and version only as the sole argument", () => {
    expect(classifyRootArgv(["--help"])).toEqual({ kind: "help" });
    expect(classifyRootArgv(["-h"])).toEqual({ kind: "help" });
    expect(classifyRootArgv(["help"])).toEqual({ kind: "help" });
    expect(classifyRootArgv(["--version"])).toEqual({ kind: "version" });
    expect(classifyRootArgv(["-v"])).toEqual({ kind: "version" });
    expect(classifyRootArgv(["--help", "extra"]).kind).toBe("usage");
    expect(classifyRootArgv(["-h", "extra"]).kind).toBe("usage");
    expect(classifyRootArgv(["help", "extra"]).kind).toBe("usage");
    expect(classifyRootArgv(["--version", "extra"]).kind).toBe("usage");
    expect(classifyRootArgv(["-v", "extra"]).kind).toBe("usage");
  });

  it("rejects unknown commands", () => {
    expect(classifyRootArgv(["bogus"])).toEqual({ kind: "usage", message: "Unknown command: bogus" });
    expect(classifyRootArgv(["--unknown"]).kind).toBe("usage");
  });
});

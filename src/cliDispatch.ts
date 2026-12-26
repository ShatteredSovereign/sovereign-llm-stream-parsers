/**
 * Root command-line dispatch for `--help`, `--version` and unknown flags.
 *
 * Internal module used by the `bin` entry. Help and version succeed only when
 * they are the sole argument; extra tokens are usage errors.
 *
 * @packageDocumentation
 */

/** How the root command line should proceed. */
export type RootCliAction =
  | { readonly kind: "feedback" }
  | { readonly kind: "update"; readonly command: "check-update" | "update" }
  | { readonly kind: "version" }
  | { readonly kind: "help" }
  | { readonly kind: "usage"; readonly message: string };

const HELP_FLAGS = new Set(["--help", "-h", "help"]);
const VERSION_FLAGS = new Set(["--version", "-v"]);

function extraAfter(flag: string, rest: readonly string[]): RootCliAction {
  return { kind: "usage", message: "Unexpected arguments after " + flag + ": " + rest.join(" ") };
}

function knownCommand(command: string): RootCliAction | undefined {
  if (command === "feedback") return { kind: "feedback" };
  if (command === "check-update" || command === "update") return { kind: "update", command };
  return undefined;
}

function flagAction(command: string, rest: readonly string[], flags: ReadonlySet<string>, kind: "help" | "version"): RootCliAction | undefined {
  if (!flags.has(command)) return undefined;
  return rest.length === 0 ? { kind } : extraAfter(command, rest);
}

/**
 * Classify `argv` (arguments after the program name) without performing I/O.
 *
 * @param argv - Tokens after the executable.
 */
export function classifyRootArgv(argv: readonly string[]): RootCliAction {
  const command = argv[0];
  if (command === undefined) return { kind: "help" };
  const rest = argv.slice(1);
  return (
    knownCommand(command) ??
    flagAction(command, rest, VERSION_FLAGS, "version") ??
    flagAction(command, rest, HELP_FLAGS, "help") ?? { kind: "usage", message: "Unknown command: " + command }
  );
}

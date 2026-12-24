#!/usr/bin/env node
/**
 * Command-line entry point for `sovereign-llm-stream-parsers` (`feedback`, `check-update`, and `update`).
 *
 * @packageDocumentation
 */

import { readFileSync } from "node:fs";
import { handleUpdateCommand } from "./updateCommand.js";
import { buildAgeHintLine, TOOL_RELEASE_DATE } from "./updateNotice.js";
import { processTerminalFacts, showStarLinks, STAR_LINKS_HELP } from "./cliStarLinks.js";
import { feedbackMain, realProcess } from "./feedbackSystem.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string };
const argv = process.argv.slice(2);
const [command, ...rest] = argv;
const io = { out: (t: string): void => { process.stdout.write(t); }, err: (t: string): void => { process.stderr.write(t); } };

if (command === "feedback") {
  process.exitCode = await feedbackMain(rest, { pkg, command: "npx " + pkg.name }, realProcess());
} else if (command === "check-update" || command === "update") {
  process.exitCode = await handleUpdateCommand(command, rest, {
    pkg,
    io,
    options: {
      command: "npx " + pkg.name,
      ...(process.argv[1] !== undefined ? { scriptPath: process.argv[1] } : {}),
      env: process.env,
    },
  });
} else if (process.argv.length === 3 && (command === "--version" || command === "-v")) {
  process.stdout.write(pkg.version + "\n");
} else {
  const help = command === undefined || command === "--help" || command === "-h";
  const text =
    pkg.name + " " + pkg.version + " is a library; see its README for how to use it in code.\n" +
    "Usage:\n" +
    "  npx " + pkg.name + " feedback        Report a bug or request a feature (run with --help for options).\n" +
    "  npx " + pkg.name + " check-update    Check npm for a newer published version (--apply, --dry-run, --json).\n" +
    "  npx " + pkg.name + " update          Upgrade a global install (or print the exact upgrade command).\n";
  const links = help && showStarLinks(processTerminalFacts(argv));
  (help ? process.stdout : process.stderr).write(links ? text + STAR_LINKS_HELP + "\n" : text);
  process.exitCode = help ? 0 : 2;
}

// Offline build-age hint: stderr only, interactive terminals only, zero network calls.
const ageHint = buildAgeHintLine({
  toolName: pkg.name,
  version: pkg.version,
  releaseDate: TOOL_RELEASE_DATE,
  now: new Date(),
  isStderrTty: process.stderr.isTTY,
  argv,
  env: process.env,
});
if (ageHint !== null) process.stderr.write(ageHint + "\n");

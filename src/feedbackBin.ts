#!/usr/bin/env node
/**
 * Command-line entry point for `sovereign-llm-stream-parsers` (`feedback` and `check-update`).
 *
 * @packageDocumentation
 */

import { readFileSync } from "node:fs";
import { runCheckUpdate } from "./checkUpdate.js";
import { processTerminalFacts, showStarLinks, STAR_LINKS_HELP } from "./cliStarLinks.js";
import { feedbackMain, realProcess } from "./feedbackSystem.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string };
const [command, ...rest] = process.argv.slice(2);
const io = { out: (t: string): void => { process.stdout.write(t); }, err: (t: string): void => { process.stderr.write(t); } };

if (command === "feedback") {
  process.exitCode = await feedbackMain(rest, { pkg, command: "npx " + pkg.name }, realProcess());
} else if (command === "check-update") {
  process.exitCode = await runCheckUpdate(rest, pkg, io, { command: "npx " + pkg.name });
} else if (process.argv.length === 3 && (command === "--version" || command === "-v")) {
  process.stdout.write(pkg.version + "\n");
} else {
  const help = command === undefined || command === "--help" || command === "-h";
  const text =
    pkg.name + " " + pkg.version + " is a library; see its README for how to use it in code.\n" +
    "Usage:\n" +
    "  npx " + pkg.name + " feedback        Report a bug or request a feature (run with --help for options).\n" +
    "  npx " + pkg.name + " check-update    Check npm for a newer published version.\n";
  const links = help && showStarLinks(processTerminalFacts(process.argv.slice(2)));
  (help ? process.stdout : process.stderr).write(links ? text + STAR_LINKS_HELP + "\n" : text);
  process.exitCode = help ? 0 : 2;
}

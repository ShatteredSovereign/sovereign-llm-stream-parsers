#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { processTerminalFacts, showStarLinks, STAR_LINKS_HELP } from "./cliStarLinks.js";
import { feedbackMain, realProcess } from "./feedbackSystem.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string };
const [command, ...rest] = process.argv.slice(2);

if (command === "feedback") {
  process.exitCode = await feedbackMain(rest, pkg, "npx " + pkg.name, undefined, realProcess());
} else if (process.argv.length === 3 && (command === "--version" || command === "-v")) {
  // Only the version number, on stdout, with exit 0, like most command-line tools.
  process.stdout.write(pkg.version + "\n");
} else {
  const help = command === undefined || command === "--help" || command === "-h";
  const text =
    pkg.name + " " + pkg.version + " is a library; see its README for how to use it in code.\n" +
    "Usage: npx " + pkg.name + " feedback    Report a bug or request a feature (run with --help for options).\n";
  // Links only for a person at a terminal, never in CI or when output is piped (cliStarLinks.ts).
  const links = help && showStarLinks(processTerminalFacts(process.argv.slice(2)));
  (help ? process.stdout : process.stderr).write(links ? text + STAR_LINKS_HELP + "\n" : text);
  process.exitCode = help ? 0 : 2;
}

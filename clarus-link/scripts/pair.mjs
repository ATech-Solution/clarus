#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { installHelper, noteClaude } from "./helper.mjs";
import { installStatusLine, pair, readConfig, repoFromRemote } from "./lib.mjs";

const [code, hub] = process.argv.slice(2);
const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
// A code made for this computer needs no folder; a code made for one repo is tried with the folder's repo (LINK-6, PAIR-2).
let repo;
try {
  repo = repoFromRemote(execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
} catch {
  repo = undefined;
}
if (!code || !hub) {
  console.error("Use the code and the address Relay shows you.");
  process.exit(1);
}
await pair({ hub, repo, code, dir }).then(
  (paired) => {
    console.log("Paired this computer with Clarus. Start a new session in a project, or type /clear, to connect.");
    // HELPER-4 (owner 2026-11-19): the helper is installed once, here, with the same pairing.
    if (paired?.scope === "device") {
      try {
        noteClaude(dir);
        console.log(installHelper({ dir }));
      } catch {
        // The pairing stands; Settings → Computers shows "No helper yet".
      }
    }
    // AGENTS-2: pairing also lets Relay show context and usage, unless the person turned it off before.
    if (!readConfig(dir).statusLineOff) {
      try {
        console.log(installStatusLine(dir));
      } catch {
        // The pairing stands; the status line stays the person's own.
      }
    }
  },
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);

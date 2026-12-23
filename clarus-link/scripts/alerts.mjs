#!/usr/bin/env node
// REACH-4: /clarus-link:alerts on|off, the person's own switch for the desktop alert when Clarus wakes an idle session.
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig, writeConfig } from "./lib.mjs";

const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const word = process.argv[2];
if (word !== "on" && word !== "off") {
  console.log("Use /clarus-link:alerts on, or /clarus-link:alerts off.");
} else {
  writeConfig(dir, { ...readConfig(dir), alerts: word });
  console.log(word === "off" ? "Clarus will not show a desktop alert when it wakes your agent." : "Clarus shows a desktop alert when it wakes your agent.");
}

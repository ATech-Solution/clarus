#!/usr/bin/env node
// STANDUP-3 amended 2026-12-24: /clarus-link:standup prints what the agent does to write and send the user's daily standup note.
import { context, standupNow } from "./lib.mjs";

if (!context(process.cwd())) {
  process.stdout.write("Clarus does not follow this folder: open Claude Code in a project Clarus follows (or pair it with /clarus-link:pair), then type /clarus-link:standup again. Tell the user this in one line and do nothing else.\n");
} else {
  process.stdout.write(`${standupNow()}\n`);
}

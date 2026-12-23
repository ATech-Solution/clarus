#!/usr/bin/env node
// AGENTS-2: the status line passes through here. The person's own status line runs first and is shown as it is;
// then context and usage go to Relay, debounced. It always exits 0: a problem here must never reach the status line.
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { budget, context, dueReading, forgetSession, installStatusLine, ownStatusLine, post, readingFromStatus, removeStatusLine, sessionToken } from "./lib.mjs";

const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
/** How long the person's own status line may take before the wrapper stops waiting for it. */
const OWN_LINE_MS = 10_000;

async function main() {
  const arg = process.argv[2];
  if (arg === "on" || arg === "off") {
    console.log(arg === "on" ? installStatusLine(dir) : removeStatusLine(dir));
    return;
  }
  // E5-R1-F17: the child that posts a reading, on its own: the status line already ended.
  if (arg === "--post") {
    const { cwd, sessionId, reading } = JSON.parse(process.argv[3] ?? "{}");
    const c = context(cwd);
    if (!c || typeof sessionId !== "string") return;
    const left = budget(800);
    const token = await sessionToken(c.dir, c.config, c.repo, Date.now(), left());
    if (token && (await post(c.config.hub, "/api/link/signals", { kind: "quota.reading", sessionId, ...reading }, token, left())) === 401) forgetSession(c.dir, c.repo);
    return;
  }
  // E5-R1-F20: a word that is not on or off is a person typing the command: say how, never wait for a status line.
  if (arg) {
    console.log("Use /clarus-link:statusline on, or /clarus-link:statusline off.");
    return;
  }
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const own = ownStatusLine(dir);
  if (typeof own?.command === "string" && own.command.trim()) {
    // E5-R1-F19 (lean, 2026-11-11): a slow status line (a first npx run) gets 10 s before it is cut, not 3.
    const out = spawnSync(own.command, { shell: true, input: text, encoding: "utf8", timeout: OWN_LINE_MS, stdio: ["pipe", "pipe", "ignore"] });
    if (out.stdout) process.stdout.write(out.stdout);
  }
  let status;
  try {
    status = JSON.parse(text);
  } catch {
    return;
  }
  const reading = readingFromStatus(status);
  const sessionId = typeof status?.session_id === "string" ? status.session_id : undefined;
  if (!reading || !sessionId) return;
  const cwd = status.workspace?.current_dir ?? status.cwd ?? process.cwd();
  const c = context(cwd);
  if (!c || !dueReading(dir, sessionId, reading)) return;
  // E5-R1-F17: the status line never waits for Relay. A child of its own posts the reading; this one ends now.
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--post", JSON.stringify({ cwd, sessionId, reading })], { detached: true, stdio: "ignore", env: process.env, windowsHide: true })
    .on("error", () => {})
    .unref();
}

main().catch(() => {});

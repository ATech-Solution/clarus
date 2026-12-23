#!/usr/bin/env node
// The ladder's rungs 2, 4 and 5 (design Epic 03 §5). It always ends quietly: a problem here must never reach the session.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { PERSON_KEY, alertsOn, usageNotice, helperWait, budget, desktopAlert, desktopEntry, nextAlert, startAlertEnd, context, forgetSession, fresh, git, linkToken, markSeen, mayWait, outbox, readConfig, template } from "./lib.mjs";

const POLL_MS = 15_000;
/** HELPER-6 (H5): with the helper, a waiter is woken at once, and asks Clarus itself every 40 s (REACH-2 keeps it within 45 s). */
const HELPER_MS = 40_000;

/** One 800 ms budget for the token and the pull; no token, no pull (Hana-A1-F2). */
const waiting = async (c) => {
  const left = budget();
  // Read again each time: the waiter lives for hours, and a refused token is forgotten on disk (PP-R1-F9).
  const config = readConfig(c.dir);
  // PAIR-5, LINK-12: in a folder Clarus does not follow, the person session's outbox: this person's own requests.
  const link = await linkToken({ ...c, config }, c.folder, Date.now(), left());
  return link ? fresh(c.dir, await outbox(config.hub, link.token, left(), () => forgetSession(c.dir, link.person ? PERSON_KEY : c.repo), c.via)) : [];
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main() {
  const mode = process.argv[2];
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  // LINK-7 (A2-R1-S1): only the lead session receives rulings. A seat or a subagent carries an agent_id, and must not
  // take the signal, mark it seen or hold a waiter: the lead would never get it.
  if (input.agent_id) return;
  const cwd = input.cwd ?? process.cwd();
  const found = context(cwd);
  if (!found) return;
  const c = { ...found, folder: git(cwd, "rev-parse", "--show-toplevel") || cwd, via: mode };
  if (mode === "boundary") {
    // AGENTS-11: the lead session past a usage stop hears it at its next tool step, once per window; no server needed.
    const notice = input.session_id ? usageNotice(c.dir, String(input.session_id)) : undefined;
    const signals = await waiting(c);
    if (signals.length) markSeen(c.dir, signals);
    const said = [...signals.map(template), ...(notice ? [notice] : [])];
    if (!said.length) return;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: said.join("\n") } }));
  } else if (mode === "start") {
    // REACH-6 amended 2026-12-14: Claude Code counts a session-start hook running in the background as unfinished (the
    // session then fails to start), so the start looks once, within the 800 ms budget, and ends; Stop arms the 24 h waiter.
    const signals = await waiting(c);
    if (!signals.length) return;
    markSeen(c.dir, signals);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: signals.map(template).join("\n") } }));
  } else if (mode === "stop") {
    if (input.stop_hook_active) return;
    const signals = await waiting(c);
    if (!signals.length) return;
    markSeen(c.dir, signals);
    process.stdout.write(JSON.stringify({ decision: "block", reason: signals.map(template).join("\n") }));
  } else if (mode === "wait" && mayWait(process.env)) {
    // One waiter per session: every Stop arms this hook, and the last one still running is enough.
    const lock = join(c.dir, `relay-link-wait-${String(input.session_id).replace(/\W/g, "")}.pid`);
    if (existsSync(lock) && alive(Number(readFileSync(lock, "utf8")))) return;
    writeFileSync(lock, String(process.pid));
    for (;;) {
      const signals = await waiting(c);
      if (signals.length) {
        markSeen(c.dir, signals);
        // REACH-4: an idle session woken by Clarus also tells the person on the desktop, unless they turned it off.
        // Amended 2026-11-26 (REACH-4, D6, D8): one alert per project per 5 minutes, with the count; on Linux named Clarus.
        const shown = alertsOn(readConfig(c.dir)) ? nextAlert(c.dir, c.repo) : undefined;
        const alert = shown?.show ? desktopAlert(process.platform, c.repo, shown.count, process.platform === "linux" ? desktopEntry() : undefined) : undefined;
        if (alert) {
          spawn(alert[0], alert[1], { detached: true, stdio: "ignore", env: { ...process.env, ...(alert[2] ?? {}) } }).on("error", () => {}).unref();
          // Backlog 254: the wakes held in this window show their count at its end, even when no wake follows.
          startAlertEnd(c.dir, c.repo, shown.state[String(c.repo ?? "")].start);
        }
        process.stderr.write(signals.map(template).join("\n"));
        process.exit(2);
      }
      await helperWait(c.dir, c.repo, { withHelper: HELPER_MS, without: POLL_MS });
    }
  }
}

main().catch(() => {});

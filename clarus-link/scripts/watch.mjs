#!/usr/bin/env node
// LINK-11 (spec Epic 03 §5, rung 3): the watch monitor. A lead starts it with /clarus-link:watch; Claude Code runs it in the
// background, and each line it prints reaches the session as a notification, even mid-turn. It shares what was handed over
// with rungs 2, 4 and 5, so a signal reaches the session once, and again after 30 minutes while it is still pending.
import { context, forgetSession, fresh, helperWait, markSeen, outbox, sessionToken, template } from "./lib.mjs";

const POLL_MS = Number(process.env.RELAY_LINK_WATCH_MS) || 15_000;
/** HELPER-6 (H5): with the helper, the monitor is woken at once and asks Clarus itself every 40 s. */
const HELPER_MS = 40_000;

async function main() {
  if (!context(process.cwd())) {
    process.stdout.write("Relay: this project is not paired with Relay, so there is nothing to watch.\n");
    return;
  }
  for (;;) {
    // Read again each time: the watcher lives for hours, and a refused token is forgotten on disk (PP-R1-F9).
    const c = context(process.cwd());
    const token = c ? await sessionToken(c.dir, c.config, c.repo, Date.now(), 3000) : undefined;
    if (c && token) {
      const signals = fresh(c.dir, await outbox(c.config.hub, token, 3000, () => forgetSession(c.dir, c.repo), "monitor"));
      if (signals.length) {
        markSeen(c.dir, signals);
        for (const s of signals) process.stdout.write(`${template(s)}\n`);
      }
    }
    if (c) await helperWait(c.dir, c.repo, { withHelper: HELPER_MS, without: POLL_MS });
    else await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch(() => {});

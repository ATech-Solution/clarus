#!/usr/bin/env node
// REACH-4 (backlog 254): the follow-up of a desktop alert. At the window's end the wakes it held show their count once
// ("2 messages from Clarus woke your agent in <project>"), and the next window is watched while wakes keep coming.
// Started detached by the waiter (`startAlertEnd`); it always ends quietly.
import { spawn } from "node:child_process";
import { alertsOn, desktopAlert, desktopEntry, endAlert, readConfig } from "./lib.mjs";

const [dir, repo, from, ms] = process.argv.slice(2);
const windowMs = Number(ms);
let start = Number(from);

try {
  while (dir && Number.isFinite(start) && windowMs > 0) {
    const wait = start + windowMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (!alertsOn(readConfig(dir))) break;
    const end = endAlert(dir, repo, start);
    if (!end.show) break;
    const alert = desktopAlert(process.platform, repo || undefined, end.count, process.platform === "linux" ? desktopEntry() : undefined);
    if (!alert) break;
    spawn(alert[0], alert[1], { detached: true, stdio: "ignore", env: { ...process.env, ...(alert[2] ?? {}) } }).on("error", () => {}).unref();
    start = end.start;
  }
} catch {}

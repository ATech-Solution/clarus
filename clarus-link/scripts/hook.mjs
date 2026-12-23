#!/usr/bin/env node
// One entry for every outbound hook. It always exits 0: a problem here must never reach the session.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { helperDue, noteClaude, noteSession, updateHangs } from "./helper.mjs";
import { PERSON_KEY, budget, context, dueUsage, forgetSession, git, helperUp, linkToken, oauthToken, offerWrapper, post, pluginVersion, refreshWrapper, sessionToken, signalFromHook } from "./lib.mjs";

/** Asks that run beside the hook's own work; the hook ends when they end. */
const asking = [];

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  const cwd = input.cwd ?? process.cwd();
  const c = context(cwd);
  if (!c) return;
  if (process.argv[2] === "SessionStart") {
    offerWrapper(c.dir);
    refreshWrapper(c.dir);
    // HELPER-4: a computer paired before the helper existed, or after a plugin update, gets it now, once, in the background.
    noteClaude(c.dir);
    // HELPER-7: the same when an update put a new helper in place that does not run.
    if (helperDue(c.dir, pluginVersion()) || (updateHangs(c.dir) && !(await helperUp(c.dir)))) {
      spawn(process.execPath, [fileURLToPath(new URL("./helper.mjs", import.meta.url)), "install"], { detached: true, stdio: "ignore", env: process.env, windowsHide: true })
        .on("error", () => {})
        .unref();
    }
  }
  // Proof matrix P6 (2026-12-15): a session started in a folder of several repos asks Clarus about each repo inside that it never
  // asked, so the guide's start line can say which ones Clarus does not follow (spec 2026-12-15 U1, U3).
  if (process.argv[2] === "SessionStart" && !input.agent_id && !git(cwd, "rev-parse", "--show-toplevel")) {
    const { childRepos } = await import("./guide.mjs");
    const kids = childRepos(cwd).map((d) => context(d)).filter((k) => k?.repo && k.config.sessions?.[k.repo] === undefined);
    // Alongside the rest of this hook, inside the same second (LINK-5).
    asking.push(Promise.all(kids.slice(0, 20).map((k) => sessionToken(k.dir, k.config, k.repo, Date.now(), 700))));
  }
  // HELPER-4: the helper reads this computer's sessions from these notes (repo, folder, state); nothing leaves here.
  const event = process.argv[2];
  if (input.session_id && !input.agent_id) {
    const top = git(cwd, "rev-parse", "--show-toplevel") || cwd;
    if (event === "SessionEnd") noteSession(c.dir, input.session_id, null);
    else if (event === "SessionStart" || event === "Stop") noteSession(c.dir, input.session_id, { repo: c.repo ?? null, folder: top, state: "idle" });
    else if (event === "UserPromptSubmit" || event === "PostToolUse") noteSession(c.dir, input.session_id, { repo: c.repo ?? null, folder: top, state: "working" });
  }
  const signal = signalFromHook(process.argv[2], input, { branch: git(cwd, "branch", "--show-current"), pluginVersion: pluginVersion(), root: process.argv[2] === "PostToolUse" ? git(cwd, "rev-parse", "--show-toplevel") || cwd : cwd });
  if (!signal) return;
  // GUIDE-7: a task recorded with relay_task is this session's task at once ("Agent working now"), as relay_report doing makes it.
  if (process.argv[2] === "PostToolUse" && /(^|__)relay_task$/.test(String(input.tool_name)) && !input.agent_id) {
    const { recordState } = await import("./guide.mjs");
    const title = String(input.tool_input?.title ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "/").replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 100);
    const task = recordState(git(cwd, "rev-parse", "--show-toplevel") || cwd).active.filter((t) => t.title === title).at(-1);
    if (task) Object.assign(signal, { kind: "agent.report", text: title.slice(0, 120), item: task.id, batch: task.batch, tool: undefined, target: undefined, topic: undefined });
  }
  // One 800 ms budget for the token and the post (Hana-A1-F2).
  const left = budget();
  // CLIENT-1: a start says its folder (the repo's top, else the folder Claude Code started in); Clarus keeps it for this person only.
  const folder = git(cwd, "rev-parse", "--show-toplevel") || cwd;
  // Proof matrix P3, P7: a start always takes Clarus's answer again (merged tasks, dates); a merge minutes ago counts.
  const link = await linkToken(c, folder, Date.now(), left(), event === "SessionStart" ? 0 : Infinity);
  if (!link) return;
  // PAIR-5, LINK-12: a person session (a folder Clarus does not follow) sends its start's folder, and nothing else.
  if (link.person) {
    if (signal.kind === "agent.start" && (await post(c.config.hub, "/api/link/signals", { kind: "agent.start", sessionId: signal.sessionId, folder }, link.token, left())) === 401) forgetSession(c.dir, PERSON_KEY);
    return;
  }
  if (signal.kind === "agent.start") signal.folder = folder;
  if ((await post(c.config.hub, "/api/link/signals", signal, link.token, left())) === 401) forgetSession(c.dir, c.repo);
  // AGENTS-7 (2026-11-12): usage from the subscription itself, so it shows where no status line runs (the VS Code extension).
  if (signal.sessionId && oauthToken(c.dir) && dueUsage(c.dir)) {
    spawn(process.execPath, [fileURLToPath(new URL("./usage.mjs", import.meta.url)), cwd, signal.sessionId], { detached: true, stdio: "ignore", env: process.env, windowsHide: true })
      .on("error", () => {})
      .unref();
  }
}

main()
  .catch(() => {})
  .then(() => Promise.allSettled(asking));

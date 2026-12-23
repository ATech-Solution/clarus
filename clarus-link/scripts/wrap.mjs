// CLIENT-5 (spec docs/design/2026-11-17-client-wrapper-and-backlog-design.md W4–W7): the wrapper on the person's computer.
// The client folder moves inside a new wrapper folder that ignores it; the wrapper holds only Clarus's records and is
// pushed to the company's repo. Nothing is written to the client repo, and no client file is ever committed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { startBatch } from "./records.mjs";

const NAME = /^[a-z0-9][a-z0-9._-]{0,59}$/;
const REPO = /^[\w.-]+\/([\w.-]+)$/;
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (cwd, ...args) => {
  try {
    return git(cwd, ...args);
  } catch {
    return undefined;
  }
};

/**
 * `relay_wrap_create`: `folder` (the client repo), `name` (the client project's name), `repo` (`<org>/<name>-relay`, made by
 * Clarus's App). `remoteUrl` is for tests; the push goes to GitHub otherwise. Refuses before moving anything.
 */
export function wrapClient({ folder, name, repo }, { remoteUrl, at = new Date() } = {}) {
  if (typeof name !== "string" || !NAME.test(name)) return { ok: false, why: "name" };
  if (typeof repo !== "string" || REPO.exec(repo)?.[1] !== `${name}-relay`) return { ok: false, why: "repo" };
  if (typeof folder !== "string" || !existsSync(folder) || !statSync(folder).isDirectory()) return { ok: false, why: "folder" };
  const client = resolve(folder);
  const top = tryGit(client, "rev-parse", "--show-toplevel");
  if (!top || resolve(top) !== client) return { ok: false, why: "folder" };
  // The move must never carry away work the person has not committed (it would only move, but a person's editor may lose it).
  if (tryGit(client, "status", "--porcelain") !== "") return { ok: false, why: "uncommitted" };
  const wrapper = join(dirname(client), `${name}-relay`);
  if (existsSync(wrapper)) return { ok: false, why: "exists" };
  const base = basename(client);
  const moved = join(wrapper, base);

  mkdirSync(wrapper);
  renameSync(client, moved);
  try {
    git(wrapper, "init", "-q", "-b", "main");
    writeFileSync(join(wrapper, ".gitignore"), `# The client's own repo: never committed here (Clarus, CLIENT-5).\n/${base}/\n`);
    writeFileSync(join(wrapper, "README.md"), `# ${name} — Clarus records\n\nPlans, decisions and proof for the client project \`${name}\`. The client's code lives in \`${base}/\`, its own repo, and is never committed here.\n\nStart Claude Code in this folder.\n`);
    mkdirSync(join(wrapper, "docs/agent/triage"), { recursive: true });
    writeFileSync(join(wrapper, "docs/agent/triage/backlog.md"), "# Backlog\n\n| # | Finding | Source | Lane | Sev | Filed | Class | Decision |\n|---|---|---|---|---|---|---|---|\n");
    const first = [".gitignore", "README.md", "docs/agent/triage/backlog.md"];
    git(wrapper, "add", "--", ...first);
    git(wrapper, "commit", "-q", "-m", `relay: records of the client project ${name}`, "--", ...first);
    git(wrapper, "remote", "add", "origin", remoteUrl ?? `https://github.com/${repo}.git`);
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const batch = startBatch(wrapper, { id: `${day}-baseline`, title: `Baseline — ${name}`, items: ["Read the client project and plan the first work"] }, at);
    if (!batch.ok) throw new Error(batch.why);
    // W6: a client file in the wrapper's history would reach the company's GitHub. Checked after the push too.
    if (git(wrapper, "ls-files").split("\n").some((f) => f === base || f.startsWith(`${base}/`))) throw new Error("client-file");
    // The wrapper is Clarus's own records repo, made empty by the App: its first push is Clarus's to make (the record tools
    // never push a developer's repo, spec 2026-12-15 W1).
    git(wrapper, "push", "-q", "-u", "origin", "main");
  } catch (e) {
    // Put the client folder back where it was; the wrapper held only what was written here.
    if (existsSync(moved) && !existsSync(client)) renameSync(moved, client);
    rmSync(wrapper, { recursive: true, force: true });
    return { ok: false, why: "git", detail: String(e?.message ?? e).slice(0, 200) };
  }
  return { ok: true, wrapper, client: moved };
}

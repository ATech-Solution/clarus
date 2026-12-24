#!/usr/bin/env node
// HELPER-4 (spec docs/design/2026-11-19-helper-commits-usage-reach-design.md H1–H5; owner 2026-11-19: "pastikan helper ini bisa
// sekali install ketika proses pairing komputer"): Clarus's helper. It ships in the plugin and runs on Node, which every paired
// computer already runs for the plugin's hooks; the pairing copies it to a place a plugin update does not move and installs it
// as a login item. It reports the computer's status (no file content, no code, no command text, never a token) and keeps one
// live link to Clarus. It writes nothing in any repo. Self-contained: it imports nothing from the plugin.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname as osHostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG = "relay-link.json";
const SESSIONS = "clarus-sessions.json";
const SESSION_MS = 6 * 3600_000;
const REPORT_MS = 5 * 60_000;
const UNIT = "clarus-helper.service";
const AGENT = "software.atech.clarus-helper";
const TASK = "ClarusHelper";
const STATES = ["none", "idle", "working"];

const readJson = (file, fallback) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
  } catch {
    return fallback;
  }
};

/** The plugin's hooks note each session here (its repo, folder and state); the helper reads them. Null ends one. */
export function noteSession(dir, sessionId, entry, at = Date.now()) {
  try {
    const file = join(dir, SESSIONS);
    const all = readJson(file, {});
    if (entry) all[String(sessionId)] = { repo: entry.repo ?? null, folder: entry.folder, state: STATES.includes(entry.state) ? entry.state : "idle", at };
    else delete all[String(sessionId)];
    const now = Date.now();
    for (const [id, s] of Object.entries(all)) if (now - (s?.at ?? 0) > SESSION_MS) delete all[id];
    mkdirSync(dir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(all));
    renameSync(temp, file);
  } catch {
    // A session note is only news.
  }
}

const CLAUDE_AT = "clarus-link/claude-path.json";
/** The folders and names Claude Code installs itself under, beside the PATH. */
const CLAUDE_PLACES = [".local/bin", ".claude/local", "AppData/Roaming/npm"];
const claudeIn = (folder, platform) => (platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"]).map((n) => join(folder, n)).find((f) => existsSync(f));

/**
 * HELPER-7: a login item starts with a short PATH (macOS: no Homebrew, no ~/.local/bin), so a session's hooks note where Claude
 * Code is on this computer: the one on the person's PATH, else the one that runs the session (an editor's own copy).
 */
export function noteClaude(dir, env = process.env, platform = process.platform) {
  try {
    const onPath = String(env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean).map((p) => claudeIn(p, platform)).find(Boolean);
    const at = onPath ?? (env.CLAUDE_CODE_EXECPATH && existsSync(env.CLAUDE_CODE_EXECPATH) ? env.CLAUDE_CODE_EXECPATH : undefined);
    const file = join(dir, CLAUDE_AT);
    if (!at || readJson(file, {})?.path === at) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ path: at }));
  } catch {
    // The helper looks in the usual places itself.
  }
}

/** Claude Code on this computer: where a hook saw it, the PATH, then the usual places; undefined: not here. */
export function findClaude(dir, { env = process.env, home = homedir(), platform = process.platform } = {}) {
  const noted = readJson(join(dir, CLAUDE_AT), {})?.path;
  if (typeof noted === "string" && existsSync(noted)) return noted;
  const places = [...String(env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean), ...CLAUDE_PLACES.map((p) => join(home, p)), ...(platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin"])];
  return places.map((p) => claudeIn(p, platform)).find(Boolean);
}

/** Windows runs a `.cmd` only through its shell; the arguments are this file's own fixed words. */
const shellFor = (cmd) => (/\.cmd$/i.test(cmd) ? { cmd: `"${cmd}"`, shell: true } : { cmd, shell: false });

/** `claude --version`'s x.y.z, or undefined when Claude Code is not here. */
const claudeVersion = (dir) => {
  const at = findClaude(dir);
  if (!at) return undefined;
  const { cmd, shell } = shellFor(at);
  const r = spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 5000, shell });
  return r.status === 0 ? r.stdout : undefined;
};

/** H4: the computer's status, read on the computer. The plan's name only from the credentials file: its token never leaves. */
export function statusOf({ dir, claude = claudeVersion, now = Date.now(), hostname = osHostname(), platform = process.platform, plugin }) {
  const raw = claude(dir);
  const version = /(\d{1,4}\.\d{1,4}\.\d{1,4})/.exec(raw ?? "")?.[1] ?? null;
  const oauth = readJson(join(dir, ".credentials.json"), {})?.claudeAiOauth;
  const signedIn = typeof oauth?.accessToken === "string" && oauth.accessToken.length > 0;
  const plan = signedIn && typeof oauth.subscriptionType === "string" ? oauth.subscriptionType.slice(0, 30) : null;
  const notes = Object.values(readJson(join(dir, SESSIONS), {})).filter((s) => s && now - (s.at ?? 0) <= SESSION_MS && typeof s.repo === "string");
  const projects = [];
  const sessions = [];
  for (const s of notes) {
    if (!projects.some((p) => p.repo === s.repo)) projects.push({ repo: s.repo, here: typeof s.folder === "string" && existsSync(s.folder) });
    sessions.push({ repo: s.repo, state: s.state });
  }
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : "other";
  const problem = !version ? "claude-missing" : !signedIn ? "not-signed-in" : null;
  return { computer: String(hostname).slice(0, 60), os, claude: version, signedIn, plan, plugin: plugin ?? null, projects: projects.slice(0, 50), sessions: sessions.slice(0, 50), problem };
}

const pluginVersion = () => readJson(join(dirname(fileURLToPath(import.meta.url)), "version.json"), {})?.version ?? readJson(join(dirname(fileURLToPath(import.meta.url)), "../.claude-plugin/plugin.json"), {})?.version;

/** One report. Undefined: this computer is not paired once for every repo (PAIR-1), or Clarus did not answer. */
export async function reportOnce({ dir, ...opts }) {
  const config = readJson(join(dir, CONFIG), {});
  if (!config.hub || !config.device) return undefined;
  try {
    const res = await fetch(`${config.hub}/api/helper/status`, { method: "POST", headers: { authorization: `Bearer ${config.device}`, "content-type": "application/json" }, body: JSON.stringify({ ...statusOf({ dir, plugin: opts.plugin ?? pluginVersion(), ...opts }), ...updateSaid(dir) }), signal: AbortSignal.timeout(10_000) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
}

const gitOut = (cwd, ...args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return undefined;
  }
};
/** A file's text as git holds it, untrimmed (READ-8); undefined when git cannot give it. */
const gitText = (cwd, ...args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return undefined;
  }
};
/**
 * Spec 2026-12-15 U2: the folder's GitHub repo from any remote, `origin` first: the first one in `known` (the repos this computer
 * holds a pairing or a session for), else the first on GitHub.
 */
function remoteOfTop(top, known = []) {
  const names = (gitOut(top, "remote") ?? "").split("\n").filter(Boolean);
  const repos = [...names.filter((n) => n === "origin"), ...names.filter((n) => n !== "origin")].flatMap((n) => {
    const r = repoOf(gitOut(top, "remote", "get-url", n));
    return r ? [{ repo: r, remote: n }] : [];
  });
  const set = new Set(known.map((k) => k.toLowerCase()));
  return repos.find((r) => set.has(r.repo.toLowerCase())) ?? repos[0];
}

/** owner/name of a GitHub remote, else undefined. */
const repoOf = (url) => /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url ?? "")?.slice(1, 3).join("/");
const FIELD = "\x00";
const RECORD = "\x01";

/** COMMIT-2: `git log` with counts, parsed. Counts only: a file's name is read to count it and never kept. */
function commitsOf(cwd, args) {
  // git's own escapes: a NUL cannot travel in a program's argument.
  const out = gitOut(cwd, "log", ...args, "--numstat", "--format=%x01%H%x00%P%x00%s%x00%an%x00%aI%x00%ae");
  if (!out) return [];
  // NET-3 (spec 2026-12-16 §3.1): whether the author is this computer's git user, as yes or no; the address itself never leaves.
  const me = (gitOut(cwd, "config", "user.email") ?? "").toLowerCase();
  return out.split(RECORD).filter(Boolean).map((block) => {
    const [head, ...rest] = block.split("\n");
    const [sha, parents, subject, author, at, email] = head.split(FIELD);
    let files = 0;
    let adds = 0;
    let dels = 0;
    // NET-1: whether every file is under docs/ (a record commit); the names themselves never leave.
    let docs = 0;
    for (const line of rest) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
      if (!m) continue;
      files += 1;
      adds += m[1] === "-" ? 0 : Number(m[1]);
      dels += m[2] === "-" ? 0 : Number(m[2]);
      if (m[3].startsWith("docs/")) docs += 1;
    }
    return { sha, parents: parents ? parents.split(" ") : [], subject: (subject ?? "").slice(0, 200), author: (author ?? "").slice(0, 80), at, files, adds, dels, ...(files ? { docsOnly: docs === files } : {}), ...(me ? { mine: (email ?? "").toLowerCase() === me } : {}) };
  });
}

const DAY_MS = 86_400_000;
const BRANCH_DAYS = 90;
const BRANCH_MAX = 200;
const BRANCH_AGAIN_MS = 3600_000;

/** `name\0sha\0time\0subject` per ref under `prefix`; `strip` drops the ref's leading parts. */
function refsOf(top, prefix, strip) {
  const out = gitOut(top, "for-each-ref", `--format=%(refname:lstrip=${strip})%00%(objectname)%00%(committerdate:iso-strict)%00%(subject)`, prefix) ?? "";
  const refs = new Map();
  for (const line of out.split("\n").filter(Boolean)) {
    const [name, sha, at, subject] = line.split(FIELD);
    if (name && name !== "HEAD" && sha) refs.set(name, { sha, at, subject: subject ?? "" });
  }
  return refs;
}

/** `origin`'s default branch as a ref, or undefined. */
function originDefault(top, remotes, remote = "origin") {
  const sym = gitOut(top, "symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`);
  if (sym) return sym;
  for (const name of ["main", "master"]) if (remotes.has(name)) return `refs/remotes/${remote}/${name}`;
  return undefined;
}

/**
 * BRANCH-1 (spec 2026-12-07 §4): the branches here, local and only on `origin`, with a commit in the last 90 days, newest
 * first, at most 200: tip, time, subject, `origin`'s tip of the same name, ahead and behind `origin`'s default branch.
 */
export function branchesOf(top, { heads = refsOf(top, "refs/heads", 2), remotes = refsOf(top, "refs/remotes/origin", 3), current, now = Date.now(), held = {}, remote = "origin" } = {}) {
  const list = [];
  for (const [name, h] of heads) list.push({ name, tip: h.sha, at: h.at, subject: h.subject, origin: remotes.get(name)?.sha ?? null, current: name === current, local: true });
  for (const [name, r] of remotes) if (!heads.has(name)) list.push({ name, tip: r.sha, at: r.at, subject: r.subject, origin: r.sha, current: false, local: false });
  const since = now - BRANCH_DAYS * DAY_MS;
  const shown = list
    .filter((b) => Date.parse(b.at) >= since)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, BRANCH_MAX);
  const base = originDefault(top, remotes, remote);
  return shown.map((b) => {
    const [behind, ahead] = base ? (gitOut(top, "rev-list", "--left-right", "--count", `${base}...${b.tip}`) ?? "0\t0").split(/\s+/).map(Number) : [0, 0];
    // BRANCH-2's mark "Ahead N": commits this branch has that its `origin` copy lacks.
    const unpushed = b.local && b.origin && b.origin !== b.tip ? Number(gitOut(top, "rev-list", "--count", `${b.origin}..${b.tip}`) ?? 0) || 0 : 0;
    return { name: b.name.slice(0, 120), tip: b.tip, at: b.at, subject: b.subject.slice(0, 200), origin: b.origin, unpushed, ahead: ahead || 0, behind: behind || 0, current: b.current, local: b.local, ...(b.local && held[b.name] ? { held: held[b.name] } : {}) };
  });
}

// READ-8 (spec 2026-12-07 §5): the files Clarus's reader reads (hub `isRecordPath`), BATCH.md first, then ledgers and triage.
const RECORD_FILE = /^(?:docs\/(STATUS\.md|design\/[^/]+\.md|plans\/[^/]+\/BATCH\.md|agent\/LEDGER\/[^/]+\.md|agent\/triage\/[^/]+\.md|agent\/CHANGE-SET-[^/]+\.md|agent\/review\/[^/]+-findings\.md|evidence\/[^/]+\/[^/]+\/(?:walk\.json|glance\.md)|agent\/GLANCE-[^/]+\.md)|(?:[^/]+\/)?CHANGELOG\.json)$/;
const RANK = [/\/BATCH\.md$/, /^docs\/agent\/LEDGER\//, /^docs\/agent\/triage\//];
const rank = (path) => {
  const i = RANK.findIndex((r) => r.test(path));
  return i < 0 ? RANK.length : i;
};
const LOCAL_MAX = 256 * 1024;
const BATCH_PATH = /^docs\/plans\/[^/]+\/BATCH\.md$/;

/**
 * Question 294: what a batch's file was where this commit's branch left `origin`'s default branch (null: not there), so Clarus
 * knows which of its rows are this computer's own. Undefined when that place is not known.
 */
function baseOf(top, base, sha, path) {
  const fork = base && gitOut(top, "merge-base", base, sha);
  if (!fork) return undefined;
  return gitOut(top, "cat-file", "-e", `${fork}:${path}`) === undefined ? null : gitText(top, "show", `${fork}:${path}`);
}

/**
 * READ-8: each local branch with commits its `origin` copy lacks (or with no copy there), and the record files it changes
 * against `origin`'s default branch: text (null when deleted) and when the branch last changed it. 256 KB of text a look.
 */
function localOf(top, heads, remotes, remote = "origin") {
  const base = originDefault(top, remotes, remote);
  if (!base) return [];
  let left = LOCAL_MAX;
  const out = [];
  for (const [name, h] of [...heads].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const copy = remotes.get(name)?.sha;
    const ahead = copy ? copy !== h.sha && Number(gitOut(top, "rev-list", "--count", `${copy}..${h.sha}`) ?? 0) > 0 : Number(gitOut(top, "rev-list", "--count", h.sha, "--not", `--remotes=${remote}`) ?? 0) > 0;
    if (!ahead) continue;
    const listed = (gitOut(top, "diff", "--name-status", "--no-renames", `${base}...${h.sha}`) ?? "").split("\n").filter(Boolean).map((l) => l.split("\t"));
    const files = [];
    for (const [status, path] of listed.filter(([, p]) => p && RECORD_FILE.test(p)).sort(([, a], [, b]) => rank(a) - rank(b) || (a < b ? -1 : 1))) {
      const text = status === "D" ? null : gitText(top, "show", `${h.sha}:${path}`);
      if (text === undefined) continue;
      const size = text === null ? 0 : Buffer.byteLength(text);
      if (size > left) continue;
      left -= size;
      files.push({ path, text, changed: gitOut(top, "log", "-1", "--format=%cI", h.sha, "--", path) || h.at });
    }
    if (files.length) out.push({ branch: name, tip: h.sha, at: h.at, files });
  }
  // Last, in the room left: it helps Clarus read a file, and never takes the place of one.
  for (const l of out)
    for (const f of l.files) {
      const was = f.text !== null && BATCH_PATH.test(f.path) ? baseOf(top, base, l.tip, f.path) : undefined;
      if (was === undefined || Buffer.byteLength(was ?? "") > left) continue;
      left -= Buffer.byteLength(was ?? "");
      f.base = was;
    }
  return out;
}

/**
 * Spec 2026-12-15 W2: the record files changed in the working tree (staged or not, new or deleted), with their size and time,
 * so a record written and not committed shows as Local too. Sorted by path; [] when none.
 */
function workingRecords(top) {
  // Untrimmed (proof matrix P2): a line starts with its two status letters, the first often a space (` M` changed, not staged).
  const out = (gitText(top, "status", "--porcelain", "-z", "--untracked-files=all", "--no-renames") ?? "").split("\0").filter(Boolean);
  return out
    .map((l) => ({ status: l.slice(0, 2), path: l.slice(3) }))
    .filter(({ path }) => RECORD_FILE.test(path))
    .map(({ status, path }) => {
      try {
        const st = statSync(join(top, path));
        return { path, size: st.size, mtime: st.mtimeMs };
      } catch {
        return { path, size: -1, mtime: 0, gone: status.includes("D") };
      }
    })
    .sort((x, y) => (x.path < y.path ? -1 : 1));
}

/** W2: the working tree's record files laid over the checked-out branch's Local entry (or a new one at its tip). */
function withWorking(top, list, branch, tip, dirty, base) {
  if (!branch || !tip || !dirty.length) return list;
  const files = dirty.flatMap((d) => {
    if (d.size < 0) return [{ path: d.path, text: null, changed: new Date().toISOString(), working: true }];
    let text;
    try {
      text = readFileSync(join(top, d.path), "utf8");
    } catch {
      return [];
    }
    if (Buffer.byteLength(text) > LOCAL_MAX) return [];
    const was = BATCH_PATH.test(d.path) ? baseOf(top, base, tip, d.path) : undefined;
    return [{ path: d.path, text, changed: new Date(d.mtime).toISOString(), working: true, ...(was !== undefined ? { base: was } : {}) }];
  });
  if (!files.length) return list;
  const at = new Date(Math.max(...dirty.map((d) => d.mtime || 0)) || Date.now()).toISOString();
  const was = list.find((l) => l.branch === branch);
  if (!was) return [...list, { branch, tip, at, files }];
  const paths = new Set(files.map((f) => f.path));
  return list.map((l) => (l === was ? { ...l, at: at > l.at ? at : l.at, files: [...files, ...l.files.filter((f) => !paths.has(f.path))].sort((x, y) => rank(x.path) - rank(y.path) || (x.path < y.path ? -1 : 1)) } : l));
}

/** COMMIT-2: the branch each history commit is nearest to (`git name-rev`), for the first looks: one here, else the remote's. */
function nearestBranch(top, shas, remote = "origin") {
  const ask = (list, refs) => {
    const out = list.length ? gitOut(top, "name-rev", "--name-only", `--refs=${refs}/*`, "--exclude=*/HEAD", ...list) : undefined;
    const names = (out ?? "").split("\n");
    return new Map(list.map((s, i) => [s, names[i] && names[i] !== "undefined" ? names[i].replace(/[~^].*$/, "").replace(/^remotes\//, "").replace(refs === "refs/heads" ? "" : `${remote}/`, "") : undefined]));
  };
  const near = ask(shas, "refs/heads");
  for (const [s, name] of ask(shas.filter((s) => !near.get(s)), `refs/remotes/${remote}`)) near.set(s, name);
  return near;
}

/** NET-3: how far back a helper that learned to say `mine` sends its commits once more (Record all looks 90 days back). */
const AGAIN_DAYS = 120;

/** Shas of `shas` that are commits in this repo (a rewritten or collected one is not). */
const existing = (top, shas) => shas.filter((s) => s && gitOut(top, "cat-file", "-e", `${s}^{commit}`) !== undefined);

/**
 * COMMIT-2 (spec C1, C2, C5, C6; spec 2026-12-07 §2, §4): one look at a folder, read only. The first looks send the whole
 * history, oldest first, a page at a time; then the commits made since on any branch, each with the branch it was made on; a
 * push of any branch whose `origin` copy moved; and the branches when they changed (or each hour). `state` is this folder's own,
 * advanced in place. A client folder inside a wrapper also names the wrapper's repo.
 */
export function scanFolder(folder, state, { pageSize = 500, now = Date.now(), known = [] } = {}) {
  if (!existsSync(folder)) return undefined;
  const top = gitOut(folder, "rev-parse", "--show-toplevel");
  if (!top) return undefined;
  // Spec 2026-12-15 U2, proof matrix P4: the remote that names the followed repo (`origin` first) is the one whose branches
  // count as pushed.
  const found = remoteOfTop(top, known);
  const repo = found?.repo;
  const remote = found?.remote ?? "origin";
  const parentTop = gitOut(dirname(top), "rev-parse", "--show-toplevel");
  const wrapper = parentTop && parentTop !== top ? repoOf(gitOut(parentTop, "remote", "get-url", "origin")) : undefined;
  const branch = gitOut(top, "branch", "--show-current") || undefined;
  const head = gitOut(top, "rev-parse", "--verify", "-q", "HEAD");
  const heads = refsOf(top, "refs/heads", 2);
  const remotes = refsOf(top, `refs/remotes/${remote}`, 3);
  const tips = Object.fromEntries([...heads].map(([n, h]) => [n, h.sha]));
  let commits = [];
  if (state.historyDone && !state.mineSent) {
    state.historyDone = false;
    state.historySent = 0;
    state.historyAgain = new Date(now - AGAIN_DAYS * DAY_MS).toISOString();
  }
  if (!state.historyDone) {
    const sent = state.historySent ?? 0;
    // A stash is no commit of anyone's work.
    const all = head ? (gitOut(top, "rev-list", "--exclude=refs/stash", "--all", "--topo-order", "--reverse", ...(state.historyAgain ? [`--since=${state.historyAgain}`] : [])) ?? "").split("\n").filter(Boolean) : [];
    const page = all.slice(sent, sent + pageSize);
    const near = nearestBranch(top, page, remote);
    commits = page.length ? commitsOf(top, ["--no-walk=unsorted", ...page]).map((c) => ({ ...c, branch: near.get(c.sha) ?? branch ?? null })) : [];
    state.historySent = sent + page.length;
    if (page.length < pageSize) {
      state.historyDone = true;
      state.mineSent = true;
      delete state.historyAgain;
      state.head = head;
      state.tips = tips;
    }
  } else {
    // An older helper kept only `head`: that is what it had sent.
    const known = existing(top, [...new Set([...Object.values(state.tips ?? {}), state.head])]);
    const moved = head !== state.head || Object.keys(tips).some((n) => tips[n] !== state.tips?.[n]);
    if (moved) {
      const not = known.length ? ["--not", ...known] : [];
      const fresh = (gitOut(top, "rev-list", "--reverse", "--topo-order", ...(head ? [head] : []), "--branches", ...not) ?? "").split("\n").filter(Boolean);
      const owner = new Map();
      // A commit belongs to the first branch that reaches it: the checked-out one, then the others by name.
      const order = [...(branch && tips[branch] ? [branch] : []), ...Object.keys(tips).filter((n) => n !== branch).sort()];
      for (const name of order) {
        if (owner.size === fresh.length) break;
        if (tips[name] === state.tips?.[name]) continue;
        for (const s of (gitOut(top, "rev-list", tips[name], ...not) ?? "").split("\n").filter(Boolean)) if (!owner.has(s)) owner.set(s, name);
      }
      commits = fresh.length ? commitsOf(top, ["--no-walk=unsorted", ...fresh]).map((c) => ({ ...c, branch: owner.get(c.sha) ?? branch ?? null })) : [];
    }
    state.head = head;
    state.tips = tips;
  }
  // A push: an `origin` copy that moved, or a new one, since the last look. The first look only learns them (an older helper
  // knew only the checked-out branch's copy).
  const upstream = Object.fromEntries([...remotes].map(([n, r]) => [n, r.sha]));
  let before = state.upstreams;
  if (!before) {
    before = { ...upstream };
    if (state.seenUpstream && branch) before[branch] = state.upstream;
    if (!state.seenUpstream) before = { ...upstream };
  }
  const pushes = Object.keys(upstream)
    .filter((n) => !(n in before) || before[n] !== upstream[n])
    .sort((a, b) => (a === branch ? -1 : b === branch ? 1 : a < b ? -1 : 1))
    .map((n) => ({ branch: n, sha: upstream[n] }));
  state.upstreams = upstream;
  state.seenUpstream = true;
  delete state.upstream;
  // BRANCH-1: the list when it changed, and each hour so Clarus knows this computer still has them.
  let branches;
  const key = JSON.stringify([branch ?? null, Object.entries(tips).sort(), Object.entries(upstream).sort(), Object.entries(state.held ?? {}).sort()]);
  if (key !== state.branchesKey || now - (state.branchesAt ?? 0) >= BRANCH_AGAIN_MS) {
    branches = branchesOf(top, { heads, remotes, current: branch, now, held: state.held, remote });
    state.branchesKey = key;
    state.branchesAt = now;
  }
  // READ-8: a folder's own repo only (a client repo inside a wrapper holds no record); when a tip moved, or each hour.
  let local;
  if (!wrapper) {
    const dirty = workingRecords(top);
    const key = JSON.stringify([Object.entries(tips).sort(), Object.entries(upstream).sort(), dirty.map((d) => [d.path, d.size, d.mtime])]);
    if (key !== state.localKey || (state.localSent && now - (state.localAt ?? 0) >= BRANCH_AGAIN_MS)) {
      const list = withWorking(top, localOf(top, heads, remotes, remote), branch, branch ? heads.get(branch)?.sha : undefined, dirty, originDefault(top, remotes, remote));
      if (list.length || state.localSent) local = list;
      state.localSent = list.length > 0;
      state.localKey = key;
      state.localAt = now;
    }
  }
  return { repo, ...(wrapper ? { wrapper } : {}), commits, ...(pushes.length ? { pushes, pushed: pushes[0] } : {}), ...(branches ? { branches } : {}), ...(local ? { local } : {}) };
}

const PUSH_AGAIN_MS = 60_000;
const PUSH_TRIES = 5;
const RECORDS = "docs/";

/** PUSH-1: `git push` of one branch to `origin`, fast-forward only (no `+`, never `--force`), never asking for a password. */
function gitPush(top, name, isNew) {
  try {
    execFileSync("git", ["-C", top, "push", "--porcelain", ...(isNew ? ["--set-upstream"] : []), "origin", `refs/heads/${name}:refs/heads/${name}`], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * PUSH-1: why the helper holds a branch's new commits back, or undefined when every one only changes `docs/` and adds to
 * `origin`. WRITE-8 (spec 2026-12-21 §8): never while the repo holds GitHub workflows, which a push would start.
 */
function holdOf(top, shas, originTip, tip) {
  if (gitOut(top, "ls-tree", "-d", "--name-only", tip, ".github/workflows")) return "workflows";
  if (originTip && gitOut(top, "merge-base", "--is-ancestor", originTip, tip) === undefined) return "behind";
  for (const sha of shas) {
    if ((gitOut(top, "rev-list", "--parents", "-n", "1", sha) ?? "").split(" ").length > 2) return "merge";
    const paths = (gitOut(top, "diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-z", sha) ?? "").split("\0").filter(Boolean);
    const out = paths.find((p) => !p.startsWith(RECORDS));
    if (out) return `path:${out.includes("/") ? `${out.split("/")[0]}/` : out}`.slice(0, 85);
  }
  return undefined;
}

/**
 * PUSH-1 (spec 2026-12-07 §3): in a folder whose repo Clarus named a client wrapper, each local branch whose commits not yet
 * on `origin` all change only `docs/` is pushed, fast-forward only; a new branch with its upstream. Anything else is held,
 * with its reason, in `state.held` (sent with the branches). A refused push is tried again after a minute, 5 times per tip.
 * Never a repo Clarus did not name: the client repo inside a wrapper has its own `origin` and is never pushed.
 */
export function pushRecords(folder, state, { wrappers = [], now = Date.now(), push = gitPush } = {}) {
  const top = existsSync(folder) ? gitOut(folder, "rev-parse", "--show-toplevel") : undefined;
  if (!top) return [];
  const repo = repoOf(gitOut(top, "remote", "get-url", "origin"));
  if (!repo || !wrappers.some((w) => w.toLowerCase() === repo.toLowerCase())) return [];
  const gitDir = gitOut(top, "rev-parse", "--absolute-git-dir");
  // Mid-rebase or mid-merge the branch is not what the person means yet.
  if (!gitDir || ["rebase-merge", "rebase-apply", "MERGE_HEAD"].some((f) => existsSync(join(gitDir, f)))) return [];
  const heads = refsOf(top, "refs/heads", 2);
  const remotes = refsOf(top, "refs/remotes/origin", 3);
  const tries = state.pushTries ?? {};
  const held = {};
  const pushed = [];
  for (const [name, h] of heads) {
    // From the branch's own `origin` copy when it has one (another branch's push may already carry these commits); a new
    // branch: what no `origin` branch has.
    const since = remotes.get(name)?.sha;
    const fresh = (gitOut(top, "rev-list", h.sha, "--not", ...(since ? [since] : ["--remotes=origin"])) ?? "").split("\n").filter(Boolean);
    if (!fresh.length) {
      delete tries[name];
      continue;
    }
    const why = holdOf(top, fresh, remotes.get(name)?.sha, h.sha);
    if (why) {
      held[name] = { count: fresh.length, why };
      continue;
    }
    const t = tries[name]?.tip === h.sha ? tries[name] : { tip: h.sha, n: 0, at: 0 };
    if (t.n >= PUSH_TRIES) {
      held[name] = { count: fresh.length, why: "refused" };
      continue;
    }
    if (t.n && now - t.at < PUSH_AGAIN_MS) continue;
    if (push(top, name, !remotes.has(name))) {
      delete tries[name];
      pushed.push(name);
    } else {
      tries[name] = { tip: h.sha, n: t.n + 1, at: now };
      if (t.n + 1 >= PUSH_TRIES) held[name] = { count: fresh.length, why: "refused" };
    }
  }
  for (const name of Object.keys(tries)) if (!heads.has(name)) delete tries[name];
  state.pushTries = tries;
  state.held = held;
  return pushed;
}

/** Spec 2026-12-07 §2: the git repos directly inside a folder's repo (a wrapper's client clone), at most 20. */
export function nestedRepos(folder) {
  if (!existsSync(folder)) return [];
  // Proof matrix P5 (2026-12-15, spec U3): a session started in a folder that is not a repo brings the repos right inside it.
  const repo = gitOut(folder, "rev-parse", "--show-toplevel");
  const top = repo || folder;
  try {
    return readdirSync(top, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== ".git" && d.name !== "node_modules" && (repo || !d.name.startsWith(".")) && existsSync(join(top, d.name, ".git")))
      .map((d) => join(top, d.name))
      .slice(0, 20);
  } catch {
    return [];
  }
}

const WATCH = "clarus-commits.json";

/**
 * COMMIT-2: one look at every folder the plugin's sessions noted (and every folder looked at before). A folder's state moves on
 * only when Clarus took what was sent, so nothing is lost while the network or Clarus is away.
 */
export async function watchOnce({ dir, pageSize = 500, wrappers = [], push } = {}) {
  const config = readJson(join(dir, CONFIG), {});
  if (!config.hub || !config.device) return 0;
  const states = readJson(join(dir, WATCH), {});
  const noted = Object.values(readJson(join(dir, SESSIONS), {})).map((x) => x?.folder).filter((f) => typeof f === "string");
  // Spec 2026-12-07 §2: a session in a wrapper also brings the client repo inside it.
  const folders = new Set([...Object.keys(states), ...noted, ...noted.flatMap((f) => nestedRepos(f))]);
  let sent = 0;
  for (const folder of folders) {
    const next = structuredClone(states[folder] ?? {});
    const look = scanFolder(folder, next, { pageSize, known: [...Object.keys(config.repos ?? {}), ...Object.entries(config.sessions ?? {}).filter(([, v]) => v?.token).map(([k]) => k)] });
    if (!look?.repo) continue;
    // Proof matrix P4 (2026-12-15): Clarus keeps one Local list per computer and repo, so a folder's send carries the last
    // lists of this computer's other folders of the same repo (worktrees, clones); this folder's own branch wins a clash.
    if (look.local) {
      next.localList = look.local;
      next.localRepo = look.repo;
      const mine = new Set(look.local.map((l) => l.branch));
      const others = Object.entries(states)
        .filter(([f, st]) => f !== folder && st?.localRepo === look.repo && Array.isArray(st.localList) && existsSync(f))
        .flatMap(([, st]) => st.localList)
        .filter((l) => !mine.has(l.branch) && (mine.add(l.branch), true));
      look.local = [...look.local, ...others];
    }
    if (look.commits.length || look.pushed || look.branches || look.local) {
      try {
        const res = await fetch(`${config.hub}/api/helper/commits`, { method: "POST", headers: { authorization: `Bearer ${config.device}`, "content-type": "application/json" }, body: JSON.stringify(look), signal: AbortSignal.timeout(20_000) });
        // 403: a repo Clarus does not follow for this person; nothing to keep, and the look moves on.
        if (!res.ok && res.status !== 403) continue;
        sent += look.commits.length;
      } catch {
        continue;
      }
    }
    // PUSH-1: once Clarus has what this look saw, a client wrapper's record commits go up (its next look tells the push).
    if (wrappers.length) pushRecords(folder, next, { wrappers, ...(push ? { push } : {}) });
    states[folder] = next;
  }
  writeFileSync(join(dir, WATCH), JSON.stringify(states));
  return sent;
}

/**
 * REACH-8 (spec R8): Clarus asked to start a session to deliver a message on `repo` (the person's own switch allowed it). Only
 * in a folder this person's own sessions used for that project (a folder Claude Code already trusts), as Remote Control in one
 * session, so the person sees and steers it from claude.ai/code or the Claude app. False: no such folder here.
 */
export function startFor(dir, repo, { spawnFn = spawn } = {}) {
  if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return false;
  const notes = Object.values(readJson(join(dir, SESSIONS), {}));
  const folder = notes.find((n) => n?.repo === repo && typeof n.folder === "string" && existsSync(n.folder))?.folder;
  if (!folder) return false;
  try {
    const child = spawnFn("claude", ["remote-control", "--spawn", "session", "--name", `Clarus · ${repo}`], { cwd: folder, detached: true, stdio: "ignore", shell: process.platform === "win32" });
    child?.on?.("error", () => {});
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}

/**
 * STANDUP-3 amended 2026-12-24 (batch 2026-12-24-standup-without-session; owner: "kan seharusnya bisa tanpa sesi aktif"): the
 * person pressed Ask my Claude Code for their standup on `repo`. Claude Code is started in the background, with no window, in a
 * folder this person's own sessions used for that project (one Claude Code already trusts), to run /clarus-link:standup with only
 * the tools that command allows (its own script, read-only git, relay_standup); at most STANDUP_RUN_MS, one at a time per
 * project. It runs on the person's own Claude plan. Clarus hears "writing", or at once why it could not ("no-folder",
 * "no-claude", "failed"); the lines reach Clarus through relay_standup.
 */
export const STANDUP_TOOLS = ["Bash(node:*)", "Bash(git log:*)", "Bash(git status:*)", "Bash(git config:*)", "Bash(git branch:*)", "mcp__plugin_clarus-link_clarus-link__relay_standup"];
export const STANDUP_RUN_MS = 4 * 60_000;
const standupsWriting = new Set();
export function standupFor(dir, repo, ask, { spawnFn = spawn, say = (state) => void sayStandup(dir, ask, state), claude = findClaude(dir), runMs = STANDUP_RUN_MS } = {}) {
  if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo) || typeof ask !== "string" || !/^[\w-]{1,64}$/.test(ask)) return undefined;
  const notes = Object.values(readJson(join(dir, SESSIONS), {}));
  const folder = notes.find((n) => n?.repo === repo && typeof n.folder === "string" && existsSync(n.folder))?.folder;
  const tell = (state) => {
    say(state);
    return state;
  };
  if (!folder) return tell("no-folder");
  if (!claude) return tell("no-claude");
  if (standupsWriting.has(repo)) return tell("writing");
  const { cmd, shell } = shellFor(claude);
  let child;
  try {
    child = spawnFn(cmd, ["-p", "/clarus-link:standup", "--allowedTools", ...STANDUP_TOOLS], { cwd: folder, stdio: "ignore", shell });
  } catch {
    return tell("failed");
  }
  standupsWriting.add(repo);
  let over = false;
  const end = (ok) => {
    if (over) return;
    over = true;
    clearTimeout(stop);
    standupsWriting.delete(repo);
    if (!ok) say("failed");
  };
  const stop = setTimeout(() => {
    try {
      child?.kill?.();
    } catch {
      // It ended already.
    }
    end(false);
  }, runMs);
  stop.unref?.();
  child?.on?.("error", () => end(false));
  child?.on?.("exit", (code) => end(code === 0));
  return tell("writing");
}

/** What this computer did with a standup ask, to Clarus with its pairing token; a lost answer leaves Clarus's own clock. */
async function sayStandup(dir, ask, state) {
  const config = readJson(join(dir, CONFIG), {});
  if (!config.hub || !config.device) return;
  try {
    await fetch(`${config.hub}/api/helper/standup`, { method: "POST", headers: { authorization: `Bearer ${config.device}`, "content-type": "application/json" }, body: JSON.stringify({ ask, state }), signal: AbortSignal.timeout(10_000) });
  } catch {
    // Clarus says it itself when the time is over.
  }
}

/** H1: the login item of each system, as data (the tests read it; `installHelper` writes it). */
export function loginItem(platform, { home, node, script, uid }) {
  const run = `"${node}" "${script}" run`;
  if (platform === "linux") {
    const file = join(home, ".config/systemd/user", UNIT);
    const content = `[Unit]\nDescription=Clarus helper: tells Clarus this computer's status and hears it at once\n\n[Service]\nExecStart=${run}\nRestart=always\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n`;
    return { file, content, commands: [["systemctl", ["--user", "daemon-reload"]], ["systemctl", ["--user", "enable", "--now", UNIT]], ["systemctl", ["--user", "restart", UNIT]]], stop: [["systemctl", ["--user", "disable", "--now", UNIT]]] };
  }
  if (platform === "darwin") {
    const file = join(home, "Library/LaunchAgents", `${AGENT}.plist`);
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>Label</key>\n  <string>${AGENT}</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>${node}</string>\n    <string>${script}</string>\n    <string>run</string>\n  </array>\n  <key>RunAtLoad</key>\n  <true/>\n  <key>KeepAlive</key>\n  <true/>\n</dict>\n</plist>\n`;
    return { file, content, commands: [["launchctl", ["bootout", `gui/${uid}/${AGENT}`]], ["launchctl", ["bootstrap", `gui/${uid}`, file]]], stop: [["launchctl", ["bootout", `gui/${uid}/${AGENT}`]]] };
  }
  return { commands: [["schtasks", ["/Create", "/F", "/SC", "ONLOGON", "/TN", TASK, "/TR", run]], ["schtasks", ["/End", "/TN", TASK]], ["schtasks", ["/Run", "/TN", TASK]]], stop: [["schtasks", ["/End", "/TN", TASK]], ["schtasks", ["/Delete", "/F", "/TN", TASK]]] };
}

const realExec = (cmd, args) => execFileSync(cmd, args, { stdio: "ignore", timeout: 15_000 });

/**
 * PAIR-1 + H1 (owner 2026-11-19): once, at the pairing. The helper is copied beside the plugin's own files in the person's Claude
 * folder, the login item is written and started. A failure leaves the pairing standing and says how to start it by hand.
 */
export function installHelper({ dir, home = homedir(), platform = process.platform, node = process.execPath, exec = realExec, uid = process.getuid?.() ?? 0 }) {
  const to = join(dir, "clarus-link/helper");
  mkdirSync(to, { recursive: true });
  const script = join(to, "helper.mjs");
  copyFileSync(fileURLToPath(import.meta.url), script);
  const version = pluginVersion();
  if (version) writeFileSync(join(to, "version.json"), JSON.stringify({ version }));
  const item = loginItem(platform, { home, node, script, uid });
  try {
    if (item.file) {
      mkdirSync(dirname(item.file), { recursive: true });
      writeFileSync(item.file, item.content);
    }
    item.commands.forEach(([cmd, args], i) => {
      try {
        exec(cmd, args);
      } catch (e) {
        // Stopping what is not running fails: launchctl bootout first on macOS, /End on Windows; those may.
        if (!((platform === "darwin" && i === 0) || (platform === "win32" && i === 1))) throw e;
      }
    });
    return "Clarus's helper is installed: it starts with this computer and tells Clarus its status during your working hours.";
  } catch {
    return `Clarus's helper is copied but could not start by itself here. Start it with: "${node}" "${script}" run`;
  }
}

/**
 * HELPER-4 (found 2026-11-19: a computer paired before the helper existed never got it): at a session start on a computer paired
 * for every repo, the helper is due when it is not installed, or its copy is older than the plugin. Not after a reset. A session
 * still open on an older plugin never puts the older helper back (HELPER-7).
 */
export function helperDue(dir, version) {
  const config = readJson(join(dir, CONFIG), {});
  if (!config.hub || !config.device) return false;
  const copy = readJson(join(dir, "clarus-link/helper/version.json"), undefined);
  return !existsSync(join(dir, "clarus-link/helper/helper.mjs")) || !VERSION.test(copy?.version ?? "") || (VERSION.test(version ?? "") ? older(copy.version, version) : copy.version !== version);
}

/** HELPER-7: an update put the new copy in place more than a minute ago and never said done: at a session start, is it running? */
export function updateHangs(dir, now = Date.now()) {
  const s = readJson(join(dir, UPDATE), {});
  return s?.state === "trying" && typeof s.placed === "number" && now - s.placed > 60_000;
}

/** /clarus-link:reset: the helper goes with the pairing. */
export function uninstallHelper({ dir, home = homedir(), platform = process.platform, exec = realExec, uid = process.getuid?.() ?? 0 }) {
  const item = loginItem(platform, { home, node: process.execPath, script: join(dir, "clarus-link/helper/helper.mjs"), uid });
  for (const [cmd, args] of item.stop) {
    try {
      exec(cmd, args);
    } catch {
      // Not installed, or already stopped.
    }
  }
  if (item.file) rmSync(item.file, { force: true });
  rmSync(join(dir, "clarus-link/helper"), { recursive: true, force: true });
  for (const f of [UPDATE, UPDATE_LOCK, CLAUDE_AT]) rmSync(join(dir, f), { recursive: true, force: true });
}

/**
 * HELPER-6 (spec H5): where the helper listens for this computer's sessions. A Unix socket beside the pairing (only this user may
 * open it), a named pipe on Windows. The plugin works out the same place (`helperSocket` in lib.mjs).
 */
export function socketPath(dir, platform = process.platform) {
  if (platform === "win32") return `\\\\.\\pipe\\clarus-helper-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`;
  return join(dir, "clarus-link/helper.sock");
}

/** HELPER-6: the sessions waiting on each project; a `signal` from Clarus wakes those of its project. */
export function waiters() {
  const waiting = new Map();
  return {
    /** Resolves "signal" when Clarus says a message waits on `repo`, else "timeout" after `ms`. */
    wait(repo, ms) {
      return new Promise((done) => {
        const set = waiting.get(repo) ?? new Set();
        const wake = (why) => {
          clearTimeout(timer);
          set.delete(wake);
          if (!set.size) waiting.delete(repo);
          done(why);
        };
        const timer = setTimeout(() => wake("timeout"), ms);
        set.add(wake);
        waiting.set(repo, set);
      });
    },
    wake(repo) {
      for (const w of [...(waiting.get(repo) ?? [])]) w("signal");
    },
    count: () => [...waiting.values()].reduce((n, s) => n + s.size, 0),
  };
}

// ---------------------------------------------------------------- HELPER-7 (spec 2026-12-16 §4): the plugin updates itself

/** PLUGIN-9 (batch 2026-12-23-clarus-for-everyone): the plugin comes from the public marketplace `clarus`; `relay` was ATech's private repo. */
const PLUGIN = "clarus-link@clarus";
const OLD_PLUGIN = "clarus-link@relay";
const PUBLIC_REPO = "ATech-Solution/clarus";
/** The two commands of an update: Clarus names a version, never a command. */
export const UPDATE_COMMANDS = [["plugin", "marketplace", "update", "clarus"], ["plugin", "update", PLUGIN, "--scope", "user"]];
/**
 * PLUGIN-9: the only other commands the helper ever runs, once, on a computer that still has the plugin from `relay`: the public
 * marketplace added and the plugin installed from it (both say "already" when done before), the old one uninstalled, and the old
 * marketplace taken away (the one step whose failure is no failure: nothing runs from it any more).
 */
export const MOVE_COMMANDS = {
  add: ["plugin", "marketplace", "add", PUBLIC_REPO],
  install: ["plugin", "install", PLUGIN, "--scope", "user"],
  uninstall: ["plugin", "uninstall", OLD_PLUGIN, "--scope", "user"],
  forget: ["plugin", "marketplace", "remove", "relay"],
};

/** What this computer needs, by what Claude Code has installed: the move from `relay` (then every step it still lacks), else an update. */
export function updateCommands(dir) {
  if (!installedPlugin(dir, OLD_PLUGIN)) return UPDATE_COMMANDS;
  const here = installedPlugin(dir);
  const known = readJson(join(dir, "plugins/known_marketplaces.json"), {}) ?? {};
  return [
    ...(here ? UPDATE_COMMANDS : [MOVE_COMMANDS.add, MOVE_COMMANDS.install]),
    MOVE_COMMANDS.uninstall,
    ...(Object.hasOwn(known, "relay") ? [MOVE_COMMANDS.forget] : []),
  ];
}
const UPDATE = "clarus-link/update.json";
const UPDATE_LOCK = "clarus-link/update.lock";
const UPDATE_TRIES = 3;
const UPDATE_AGAIN_MS = 3600_000;
const UPDATE_MS = 5 * 60_000;
const LOCK_MS = 15 * 60_000;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const older = (a, b) => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

/** The plugin Claude Code has installed for this person (user scope), from `clarus` unless named: its version and folder. Undefined: none. */
export function installedPlugin(dir, id = PLUGIN) {
  const list = readJson(join(dir, "plugins/installed_plugins.json"), {})?.plugins?.[id];
  const e = Array.isArray(list) ? list.find((x) => x?.scope === "user") : undefined;
  return e && VERSION.test(e.version ?? "") && typeof e.installPath === "string" ? { version: e.version, path: e.installPath } : undefined;
}

const writeUpdate = (dir, state) => {
  mkdirSync(join(dir, "clarus-link"), { recursive: true });
  const temp = join(dir, `${UPDATE}.${process.pid}.tmp`);
  writeFileSync(temp, JSON.stringify(state));
  renameSync(temp, join(dir, UPDATE));
};
/** What the report says of the newest update: the version, trying, done or failed, why, and when. Nothing before the first. */
function updateSaid(dir) {
  const s = readJson(join(dir, UPDATE), undefined);
  return s && VERSION.test(s.to ?? "") ? { update: { to: s.to, state: s.state, ...(s.why ? { why: s.why } : {}), at: new Date(s.at ?? 0).toISOString() } } : {};
}

/** One fixed command of Claude Code: its exit and what it said. It may not ask for a password: there is nobody to answer. */
const realRun = (claude, args) =>
  new Promise((done) => {
    const { cmd, shell } = shellFor(claude);
    execFile(cmd, args, { timeout: UPDATE_MS, shell, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (e, out, err) => done({ ok: !e, missing: e?.code === "ENOENT", said: `${out}\n${err}` })).stdin?.end();
  });

const NO_ACCESS = /authenticat|permission denied|access denied|could not read (?:username|from remote)|repository not found|\b(?:401|403|404)\b|terminal prompts disabled/i;

/** The new helper answers with its version: it starts on this computer's Node. */
const realProbe = (script) => {
  const r = spawnSync(process.execPath, [script, "version"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

/** One update at a time on a computer: a folder only one can make; one left by a crash goes after 15 minutes. */
function lockUpdate(dir, now) {
  const lock = join(dir, UPDATE_LOCK);
  mkdirSync(join(dir, "clarus-link"), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      mkdirSync(lock);
      return () => rmSync(lock, { recursive: true, force: true });
    } catch {
      try {
        if (now - statSync(lock).mtimeMs < LOCK_MS) return undefined;
      } catch {
        // Gone meanwhile: try once more.
      }
      rmSync(lock, { recursive: true, force: true });
    }
  }
  return undefined;
}

/**
 * HELPER-7: Clarus named its newest plugin (`latest`) and the person's switch is on. An older installed plugin is updated with the
 * two fixed commands (a plugin still from `relay` moves to `clarus` with the fixed move, PLUGIN-9), then this helper's own copy is replaced by the new one, after the new one answered. "restart": the new copy is
 * in place and this process must end; "done": this is the new one's first look. Three tries an hour apart, then it stays failed, with why, until a newer version or an
 * update made by hand. A failure leaves everything as it was.
 */
export async function selfUpdate({ dir, latest, on, running, now = Date.now(), run = realRun, probe = realProbe, claude = findClaude(dir) }) {
  if (!on || typeof latest !== "string" || !VERSION.test(latest) || !VERSION.test(running ?? "")) return undefined;
  const held = readJson(join(dir, UPDATE), {});
  // PLUGIN-9: a computer still on the plugin from `relay` moves, even when that one is the newest already.
  const moving = Boolean(installedPlugin(dir, OLD_PLUGIN));
  if (!older(running, latest) && !moving) {
    // After a failed one it was the person's own command: no "updated by itself" then.
    if (held?.state === "failed" && !older(running, held.to)) rmSync(join(dir, UPDATE), { force: true });
    else if (held?.state === "trying" && !older(running, held.to)) {
      writeUpdate(dir, { to: running, state: "done", tries: held.tries ?? 1, at: now });
      return "done";
    }
    return undefined;
  }
  // The move counts its own tries: an update to this version just done is no try of it.
  const state = held?.to === latest && Boolean(held.move) === moving ? held : { to: latest, tries: 0 };
  const behind = () => {
    const i = installedPlugin(dir);
    return !i || older(i.version, latest) || Boolean(installedPlugin(dir, OLD_PLUGIN));
  };
  const asks = behind();
  if (asks && (state.tries >= UPDATE_TRIES || now - (state.tried ?? -Infinity) < UPDATE_AGAIN_MS)) return undefined;
  // The plugin is the newest already (by hand, or the last try stopped between the two steps): only the copy is left.
  if (!asks && now - (state.placed ?? -Infinity) < UPDATE_AGAIN_MS) return undefined;
  const unlock = lockUpdate(dir, now);
  if (!unlock) return undefined;
  const tries = asks ? (state.tries ?? 0) + 1 : (state.tries ?? 0);
  const next = { to: latest, tries, at: now, ...(asks ? { tried: now } : state.tried ? { tried: state.tried } : {}), ...(moving ? { move: true } : {}) };
  const fail = (why) => {
    writeUpdate(dir, { ...next, ...(asks ? {} : { placed: now }), state: !asks || tries >= UPDATE_TRIES ? "failed" : "trying", why });
    return "failed";
  };
  try {
    writeUpdate(dir, { ...next, state: "trying" });
    if (asks) {
      if (!claude) return fail("no-claude");
      let said = "";
      for (const args of updateCommands(dir)) {
        const r = await run(claude, args);
        said += r.said ?? "";
        if (!r.ok && args !== MOVE_COMMANDS.forget) return fail(r.missing ? "no-claude" : NO_ACCESS.test(r.said ?? "") ? "no-access" : "failed");
      }
      if (behind()) return fail(NO_ACCESS.test(said) ? "no-access" : "failed");
    }
    const from = installedPlugin(dir);
    const script = join(from.path, "scripts/helper.mjs");
    if (!existsSync(script) || probe(script) !== from.version) return fail("failed");
    const to = join(dir, "clarus-link/helper");
    mkdirSync(to, { recursive: true });
    copyFileSync(script, join(to, "helper.mjs.new"));
    renameSync(join(to, "helper.mjs.new"), join(to, "helper.mjs"));
    writeFileSync(join(to, "version.json"), JSON.stringify({ version: from.version }));
    writeUpdate(dir, { ...next, placed: now, state: "trying" });
    return "restart";
  } catch {
    return fail("failed");
  } finally {
    unlock();
  }
}

/**
 * The new copy runs: the system starts the login item again when this process ends (systemd, launchd); anywhere else the new
 * helper is started first.
 */
function startAgain(dir) {
  const kept = process.platform === "linux" ? Boolean(process.env.INVOCATION_ID) : process.platform === "darwin" ? process.env.XPC_SERVICE_NAME === AGENT : false;
  if (!kept) spawn(process.execPath, [join(dir, "clarus-link/helper/helper.mjs"), "run"], { detached: true, stdio: "ignore", env: process.env, windowsHide: true }).on("error", () => {}).unref();
  setTimeout(() => process.exit(0), 500);
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
const MAX_WAIT_MS = 120_000;

/**
 * HELPER-6 (H5): the local socket. Only `GET /wait?repo=<owner/name>&ms=<n>`, answered `signal` or `timeout`, and `GET /ping`.
 * It carries no message, no token and no path: a woken session asks Clarus for the message itself, as before.
 */
export function listenLocal(dir, w, platform = process.platform) {
  const path = socketPath(dir, platform);
  if (platform !== "win32") {
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://helper");
    if (req.method === "GET" && url.pathname === "/ping") return void res.writeHead(200, { "content-type": "text/plain" }).end("clarus-helper");
    const repo = url.searchParams.get("repo") ?? "";
    const ms = Math.min(Math.max(Number(url.searchParams.get("ms")) || 0, 0), MAX_WAIT_MS);
    if (req.method !== "GET" || url.pathname !== "/wait" || !REPO.test(repo) || !ms) return void res.writeHead(400).end();
    void w.wait(repo, ms).then((why) => res.writeHead(200, { "content-type": "text/plain" }).end(why));
  });
  server.on("error", () => {});
  server.listen(path, () => {
    if (platform !== "win32") {
      try {
        chmodSync(path, 0o600);
      } catch {
        // The folder is the person's own already.
      }
    }
  });
  return server;
}

/** H2: the live link. Server-sent events; a `check` asks for a report now. Reconnects 1 s, then up to 60 s apart. */
async function link(dir, onCheck, onSignal = () => {}) {
  let wait = 1000;
  for (;;) {
    const config = readJson(join(dir, CONFIG), {});
    if (!config.hub || !config.device) return;
    try {
      const res = await fetch(`${config.hub}/api/helper/stream`, { headers: { authorization: `Bearer ${config.device}` } });
      if (res.status === 401) return;
      if (res.ok && res.body) {
        wait = 1000;
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let at;
          while ((at = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            if (/^event: check$/m.test(block)) void onCheck();
            // HELPER-6 (H5): a message waits on a project: wake this computer's sessions waiting on it.
            if (/^event: signal$/m.test(block)) {
              try {
                const repo = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "{}").repo;
                if (typeof repo === "string" && REPO.test(repo)) onSignal(repo);
              } catch {
                // A signal Clarus could not have sent.
              }
            }
            // STANDUP-3 amended 2026-12-24: the person asked for their standup; its data is the project's name and the ask's id.
            if (/^event: standup$/m.test(block)) {
              try {
                const { repo, ask } = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "{}");
                standupFor(dir, repo, ask);
              } catch {
                // A standup Clarus could not have sent.
              }
            }
            // REACH-8: a start, for one project; its data is the project's name only.
            if (/^event: start$/m.test(block)) {
              const data = /^data: (.*)$/m.exec(block)?.[1];
              try {
                const repo = JSON.parse(data ?? "{}").repo;
                if (!startFor(dir, repo)) void onCheck();
              } catch {
                // A start Clarus could not have sent.
              }
            }
          }
        }
      }
    } catch {
      // The link dropped: no network, asleep, a Clarus restart.
    }
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(wait * 2, 60_000);
  }
}

async function run() {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  // PUSH-1: Clarus's answer names the client wrappers to push (none while the person's switch is off).
  let wrappers = [];
  // Read once: the copy on the disk may be a newer one's before this process ends.
  const running = pluginVersion();
  const update = (answer) =>
    selfUpdate({ dir, latest: answer?.plugin?.latest, on: answer?.plugin?.selfUpdate === true, running }).then((done) => {
      if (done === "restart") startAgain(dir);
      // Told at once, not at the next report in 5 minutes.
      else if (done) void reportOnce({ dir, plugin: running });
    });
  const report = async () => {
    const answer = await reportOnce({ dir, plugin: running });
    void update(answer).catch(() => {});
    if (answer) wrappers = Array.isArray(answer.pushRecords) ? answer.pushRecords.filter((r) => typeof r === "string") : [];
    return answer;
  };
  await report();
  setInterval(() => void report(), REPORT_MS);
  // COMMIT-2: the folders, every 5 s, one look at a time.
  let looking = false;
  setInterval(() => {
    if (looking) return;
    looking = true;
    void watchOnce({ dir, wrappers }).finally(() => {
      looking = false;
    });
  }, 5000);
  // HELPER-6 (H5): the sessions of this computer wait here, and are woken when Clarus says a message waits.
  const w = waiters();
  listenLocal(dir, w);
  // Without a live link it keeps reporting on its clock; the link only makes Clarus's asks arrive at once.
  for (;;) {
    await link(dir, report, (repo) => w.wake(repo));
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

const main = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (main && process.argv[2] === "run") void run();
// HELPER-7: the helper that runs asks a new copy this before it makes place for it.
if (main && process.argv[2] === "version") console.log(pluginVersion() ?? "");
// HELPER-4: started detached by a session start that found the helper due; it says nothing (a hook's output reaches the session).
if (main && process.argv[2] === "install") {
  try {
    installHelper({ dir: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude") });
  } catch {
    // Next session start tries again.
  }
}

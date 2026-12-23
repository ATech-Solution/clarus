#!/usr/bin/env node
// The guide (spec docs/design/2026-12-14-guided-recording-and-planned-timeline-design.md §4): reads the records on this
// computer as Clarus reads them, and tells the agent and the person what is missing. Local files, and at most 800 ms of Clarus; it always
// exits 0 and says nothing on any error: a problem here must never reach the session.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** The words a State cell may start with: equal to core's KEYWORD (core/src/state-map.ts; a test holds them equal). */
const KEYWORD = /^(queue|wave\s+([0-9a-z]+)|in[\s-]flight|in[\s-]review|review|merged|done|released|parked|dropped|pr\s+#?[0-9]+\s+(?:open(?:ed)?|merged)|landed(?:\s+(?:locally|on)\b)?|built|(?:part[\s-]+)?closed)\b/i;
/** A task's id: equal to core's WHOLE (core/src/item-id.ts; a test holds them equal). */
const ITEM_ID = /^[a-z0-9](?:[a-z0-9.-]{0,18}[a-z0-9])?$/i;
const BATCH_FILE = /^docs\/plans\/([^/]+)\/BATCH\.md$/;
/** What the agent is told a State may start with. */
export const STATE_WORDS = "queue, in flight, review (or PR #<n> open), merged (or PR #<n> merged), parked";

const plain = (t) => String(t).replace(/\*\*/g, "").replace(/`/g, "").trim();
const splitCells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
const isSeparator = (line) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(String(line).trim());
const col = (header, name) => header.findIndex((h) => h.toLowerCase() === name.toLowerCase());

/** The id a `#` cell (or an agent's `item`) holds, as core's itemIdOf reads it: a long dash is kept as `-`; undefined when none. */
export function itemIdOf(cell) {
  const id = plain(cell).replace(/^#/, "").replace(/–/g, "-");
  return ITEM_ID.test(id) && !id.includes("..") ? id : undefined;
}

/** The state a cell names, as core's mapStateCell decides it; null when none. */
export function stateOf(cell) {
  const m = KEYWORD.exec(plain(cell));
  if (!m) return null;
  const word = (m[1] ?? "").toLowerCase();
  if (word.startsWith("pr")) return word.endsWith("merged") ? "merged" : "review";
  if (word === "review" || /^in[\s-]review$/.test(word)) return "review";
  // PARSE-1 amended 2026-12-15: devteam's older words, as core reads them.
  if (/^(landed\s|built|part)/.test(word)) return "in-flight";
  if (word === "landed" || word === "closed") return "merged";
  if (word === "queue" || word.startsWith("wave")) return "queue";
  if (word.startsWith("in")) return "in-flight";
  if (word === "merged" || word === "done" || word === "released") return "merged";
  return "parked";
}

/** GUIDE-1: a BATCH.md's tasks and its lines Clarus cannot read (core's parseBatchFile rules). */
export function readBatch(text) {
  const lines = String(text).split(/\r?\n/);
  const items = [];
  const unread = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.includes("|") || !isSeparator(lines[i + 1] ?? "")) continue;
    const header = splitCells(line);
    const c = { id: col(header, "#"), item: col(header, "Item"), state: col(header, "State"), est: col(header, "Est") };
    if (c.id < 0 || c.state < 0) continue;
    let j = i + 2;
    for (; j < lines.length; j++) {
      const raw = lines[j] ?? "";
      if (!raw.includes("|") || raw.trim() === "") break;
      const cells = splitCells(raw);
      if (cells.length !== header.length) {
        unread.push({ line: j + 1, raw, reason: "cell-count" });
        continue;
      }
      const id = itemIdOf(cells[c.id] ?? "");
      if (!id) {
        unread.push({ line: j + 1, raw, reason: "no-id" });
        continue;
      }
      const state = stateOf(cells[c.state] ?? "");
      if (!state) {
        unread.push({ line: j + 1, raw, reason: "unknown-state" });
        continue;
      }
      const est = c.est >= 0 ? plain(cells[c.est] ?? "") : "";
      // GUIDE-2 amended 2026-12-22: the plan file the Item cell names, as Clarus reads it (core/src/batch-file.ts).
      const plan = /`(item-[^`]+\.md)`/.exec(cells[c.item] ?? "")?.[1];
      // BOARD-15 amended 2026-12-22: a real agent named the file bare; Clarus reads only the backticked name, so the guide says so.
      const bare = plan ? undefined : /(?:^|\s)(item-[\w.-]+\.md)\s*$/.exec(cells[c.item] ?? "")?.[1];
      const title = (cells[c.item] ?? "").replace(/\s*(—\s*)?`item-[^`]+\.md`\s*/, " ").replace(/\s*(—\s*)?(?<=\s|^)item-[\w.-]+\.md\s*$/, "");
      items.push({ id, title: plain(title.trim()), state, ...(est && est !== "—" && est !== "-" ? { est } : {}), ...(plan ? { plan } : {}), ...(bare ? { bare } : {}), line: j + 1 });
    }
    i = j - 1;
  }
  return { items, unread };
}

const FINISHED = new Set(["merged", "parked"]);
/** RECORD-7: a batch of earlier work: equal to core's isEarlierWork (core/src/earlier.ts; a test holds them equal). */
export const EARLIER = /^\d{4}-\d{2}-\d{2}-earlier-work(-open)?(?:-\d{1,3})?$/;

/** `origin`'s default branch as a ref (`origin/main`), from `origin/HEAD`, else `origin/main` or `origin/master`; undefined: none. */
function defaultRef(root) {
  const head = gitOut(root, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD");
  if (head) return head;
  return ["origin/main", "origin/master"].find((r) => gitOut(root, "rev-parse", "-q", "--verify", `refs/remotes/${r}`));
}
function gitOut(root, ...args) {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}
function gitShow(root, spec) {
  try {
    return execFileSync("git", ["-C", root, "show", spec], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

/**
 * GUIDE-1: the records on this computer under `root`: every batch, whether it is open (a task not finished), the tasks in
 * flight or in review, and every line that does not read.
 */
export function recordState(root, mergedByClarus = []) {
  // RECORD-4 (proof matrix P3, 2026-12-15): a task Clarus marked merged (its work branch reached the default) is finished,
  // though the record a squash brought to the default branch still says it is in flight.
  const merged = new Set(mergedByClarus);
  const plans = join(root, "docs", "plans");
  const batches = [];
  if (!existsSync(plans)) return { batches, open: [], active: [], unread: [] };
  const base = defaultRef(root);
  for (const id of readdirSync(plans).sort()) {
    const file = join(plans, id, "BATCH.md");
    if (!existsSync(file)) continue;
    const { items: here, unread } = readBatch(readFileSync(file, "utf8"));
    // Spec 2026-12-15 U10: a task this folder still holds in progress that `origin`'s default branch says finished (merged in
    // another worktree, or by someone else) is finished.
    const there = base ? new Map(readBatch(gitShow(root, `${base}:docs/plans/${id}/BATCH.md`) ?? "").items.map((t) => [t.id, t.state])) : new Map();
    const items = here
      .map((t) => (FINISHED.has(t.state) ? t : FINISHED.has(there.get(t.id)) ? { ...t, state: there.get(t.id) } : merged.has(`${id}/${t.id}`) ? { ...t, state: "merged" } : t))
      .map((t) => ({ ...t, hasPlan: hasPlan(join(plans, id), t.plan) }));
    batches.push({ id, path: `docs/plans/${id}/BATCH.md`, items, unread, open: items.some((t) => !FINISHED.has(t.state)), changedAt: statSync(file).mtimeMs });
  }
  // RECORD-7: a batch of earlier work lists what was done before: it is never the work in hand, so it holds no new work.
  const open = batches.filter((b) => b.open && !EARLIER.test(b.id));
  const active = open.flatMap((b) => b.items.filter((t) => t.state === "in-flight" || t.state === "review").map((t) => ({ ...t, batch: b.id })));
  const unread = batches.flatMap((b) => b.unread.map((u) => ({ ...u, path: b.path })));
  return { batches, open, active, unread };
}

/** GUIDE-7 amended 2026-12-22: the line `relay_task` writes in a plan file when it was given no plan. */
export const PLAN_NOT_WRITTEN = "Not written yet: Claude writes what the person will see, why, and when it is done.";
/** A task's plan is there: its file exists and holds more than the line above. */
function hasPlan(dir, plan) {
  if (!plan || !existsSync(join(dir, plan))) return false;
  try {
    return !readFileSync(join(dir, plan), "utf8").includes(PLAN_NOT_WRITTEN);
  } catch {
    return false;
  }
}
/** GUIDE-2 amended 2026-12-22 (OWNER DECISION): the tasks in hand (in flight, not earlier work) whose plan is not written. */
export const noPlan = (state) => state.active.filter((t) => t.state === "in-flight" && !t.hasPlan);
const planWords = (t) =>
  t.bare
    ? `Task ${t.batch}/${t.id}'s row names its plan file without backticks, so Clarus does not read it: write it in the row as \`${t.bare}\` (in backticks, after the title and a dash), then commit it; Clarus shows it on the task's page.`
    : t.plan
    ? `Task ${t.batch}/${t.id}'s plan is not written yet: write in docs/plans/${t.batch}/${t.plan} what the person will see, why, when it is done and how it is checked, then commit it; Clarus shows it on the task's page.`
    : `Task ${t.batch}/${t.id} has no plan file: write docs/plans/${t.batch}/item-${t.id}-<short-name>.md (what the person will see, why, when it is done, how it is checked) and name it in the task's row as \`item-${t.id}-<short-name>.md\`, then commit both; Clarus shows it on the task's page.`;

const REASON = {
  "cell-count": "the row has a different number of cells than the header (a | inside a cell?)",
  "no-id": "the # cell is not a task number such as 01, 14a, 01.6 or close-A (letters, digits, dots and dashes, at most 20)",
  "unknown-state": `the State cell must start with one of: ${STATE_WORDS}`,
};

/** GUIDE-5: what the agent and the person are told after the agent wrote `file`; undefined when it reads or is no record. */
export function lintFile(root, file) {
  const rel = relative(root, file).split(sep).join("/");
  if (!BATCH_FILE.test(rel) || !existsSync(file)) return undefined;
  const { unread } = readBatch(readFileSync(file, "utf8"));
  if (!unread.length) return undefined;
  const agent = [
    `Clarus cannot read ${unread.length === 1 ? "1 line" : `${unread.length} lines`} of ${rel}, so the board leaves ${unread.length === 1 ? "it" : "them"} out. Fix ${unread.length === 1 ? "it" : "them"} now:`,
    ...unread.map((u) => `- line ${u.line}: ${REASON[u.reason]}. The line: ${u.raw.slice(0, 200)}`),
    "Keep the pull request, sha, evidence and Jira after the state word, for example: PR #478 open · `eb9d11e95` · Jira 11747.",
  ].join("\n");
  const person = `Clarus · ${unread.length === 1 ? "1 line" : `${unread.length} lines`} in ${rel} cannot be read — Claude is fixing ${unread.length === 1 ? "it" : "them"}.`;
  return { agent, person, unread };
}

/** A hook's answer: what the agent reads (additionalContext) and the line the person sees (systemMessage). */
export function hookOutput(event, { agent, person } = {}) {
  if (!agent && !person) return "";
  return JSON.stringify({ ...(person ? { systemMessage: person } : {}), ...(agent ? { hookSpecificOutput: { hookEventName: event, additionalContext: agent } } : {}) });
}

/** Where devteam keeps the records (records.mjs `devteam`): the plugin then names the devteam way, never relay_task. */
const devteam = (root) => existsSync(join(root, "docs/agent/TEAM-PARAMS.md"));

/** GUIDE-7 amended 2026-12-23 (owner: "anyone understands it"): every screen of Clarus shows a task by the name the agent gives it. */
export const PLAIN_NAME = "Name the task in plain words a manager who does not program understands: what changes for the people who use the product (\"People see who answered a question\"), never file, function, branch or workflow words.";

/** The words that tell the agent how to record a task, by who keeps the records. */
function howToRecord(root, several = false) {
  // Proof matrix P5 (2026-12-15): in a session started in a folder of several repos, relay_task is told which repo.
  const name = root.split(sep).pop();
  return devteam(root)
    ? `record it the way this repo's workflow does: a row in an open batch's docs/plans/<id>/BATCH.md (or a new batch <today>-<short-name>) with its State \`in flight\` and its Est in agent hours, and its plan file docs/plans/<id>/item-NN-<short-name>.md (what the person will see, why, when it is done, how it is checked) named in that row, then commit those files (on any branch; Clarus sees them before the push)${several ? ` in ${name}` : ""} ${PLAIN_NAME}`
    : `call relay_task${several ? ` with folder "${name}",` : " with"} a short title, your estimate in agent hours and its plan (what the person will see, why, when it is done) (it commits the record and the plan file on this branch; it never pushes). ${PLAIN_NAME}`;
}

/** One session's notes for the guide: what was said, the one refusal, the turn's starting point. Kept beside the config. */
const notesFile = (dir, sid) => join(dir, "clarus-guide", `${String(sid).replace(/\W/g, "").slice(0, 80) || "none"}.json`);
function readNotes(dir, sid) {
  try {
    return JSON.parse(readFileSync(notesFile(dir, sid), "utf8"));
  } catch {
    return {};
  }
}
function writeNotes(dir, sid, notes) {
  mkdirSync(join(dir, "clarus-guide"), { recursive: true });
  writeFileSync(notesFile(dir, sid), JSON.stringify(notes));
}

/** The repo and, inside a client wrapper, the client clones beside the records (ignored by the wrapper's git). */
function repos(root) {
  const out = [root];
  try {
    for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && d.name !== "node_modules" && !d.name.startsWith(".") && existsSync(join(root, d.name, ".git"))) out.push(join(root, d.name));
  } catch {
    /* none */
  }
  return out;
}

/** Each repo's commit and its changes outside docs/ (records never count as work to record). */
function snapshot(git, root) {
  return repos(root).map((r) => {
    const head = git(r, "rev-parse", "HEAD");
    // A file changed again keeps its status line: its size and time tell the second change apart.
    const changes = git(r, "status", "--porcelain", "--untracked-files=normal")
      .split("\n")
      .filter((l) => l.trim())
      // lib's git() trims the output, so the first line may have lost its leading space: read the path after the status.
      .map((l) => ({ l, path: l.replace(/^\s*\S{1,2}\s+/, "").replace(/^"|"$/g, "").split(" -> ").pop() }))
      .filter(({ path }) => !(r === root && path.startsWith("docs/")))
      .map(({ l, path }) => {
        try {
          const st = statSync(join(r, path));
          return `${l}:${st.size}:${st.mtimeMs}`;
        } catch {
          return l;
        }
      })
      .sort()
      .join("\n");
    return `${relative(root, r) || "."}|${head}|${changes}`;
  });
}

/** Every task of every batch with its state: a change between a turn's start and its end means the turn recorded or moved one. */
const taskMarks = (state) => state.batches.flatMap((b) => b.items.map((t) => `${b.id}/${t.id}:${t.state}`));

/** U3: the repo holds changes outside docs/ that are not committed. */
const hasWork = (git, root) => git(root, "status", "--porcelain").split("\n").some((l) => l.trim() && !/^\s*\S{1,2}\s+"?docs\//.test(l));

/** True when `file` is project work: inside the repo, and not a record (docs/). */
function isWork(root, file) {
  if (typeof file !== "string" || !file) return false;
  const rel = relative(root, isAbsolute(file) ? file : resolve(root, file)).split(sep).join("/");
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.startsWith("docs/");
}

const COMMIT = /(^|[;&|]\s*|\s)git(\s+-\S+(\s+\S+)?)*\s+commit\b/;
const SHIPPED = /(^|[;&|]\s*|\s)(git(\s+-\S+(\s+\S+)?)*\s+push\b|gh\s+pr\s+(create|merge)\b)/;

/** Clarus follows this repo: an install token for it, or a session token Clarus gave for it (a held null means it does not). */
export const followed = (config, repo) => Boolean(repo && (config?.repos?.[repo] || config?.sessions?.[repo]?.token));

/** The refusal may be off for this project (GUIDE-8): Clarus says so with the session's token; on unless it said off. */
const gateOn = (config, repo) => config?.sessions?.[repo]?.gate !== false;

/** GUIDE-6: the start line for the person: the open batch, its tasks per column, and what is missing. */
export function startLine(repo, state, root, plans = {}) {
  const name = repo ?? root.split(sep).pop();
  if (!state.open.length) return `Clarus · ${name} · No open batch — Claude records new work in a batch before it changes code.${state.unread.length ? ` · ${state.unread.length} lines cannot be read` : ""}`;
  const b = state.open.at(-1);
  const count = (st) => b.items.filter((t) => t.state === st).length;
  const parts = [`batch ${b.id}`];
  const cols = [["in-flight", "in progress"], ["review", "in review"], ["queue", "to do"]].map(([st, w]) => (count(st) ? `${count(st)} ${w}` : "")).filter(Boolean);
  if (cols.length) parts.push(cols.join(", "));
  // PLAN-4: the dates Clarus computed for this batch at the last session start (none until it carries an estimate).
  const p = plans[b.id];
  if (p?.likely && p?.safe) parts.push(`ends likely ${p.likely}, safe ${p.safe}${p.late ? " (after its Due date)" : ""}`);
  const missing = [];
  if (!state.active.length) missing.push("no task in progress");
  const noEst = b.items.filter((t) => t.state !== "merged" && t.state !== "parked" && !t.est).length;
  if (noEst) missing.push(`${noEst} without an estimate`);
  const planless = noPlan(state).filter((t) => t.batch === b.id).length;
  if (planless) missing.push(`${planless} without a plan`);
  if (state.unread.length) missing.push(`${state.unread.length} lines cannot be read`);
  return `Clarus · ${name} · ${parts.join(" · ")}${missing.length ? ` · missing: ${missing.join(", ")}` : ""}`;
}

/** GUIDE-2: what a prompt brings the agent and, once, the person. */
export function promptWords(root, state, notes, several = false) {
  const name = root.split(sep).pop();
  const fix = state.unread.length ? ` Also: ${state.unread.length === 1 ? "1 line" : `${state.unread.length} lines`} of ${[...new Set(state.unread.map((u) => u.path))].join(", ")} cannot be read by Clarus; fix them (the State starts with one of: ${STATE_WORDS}).` : "";
  if (state.active.length) {
    const list = state.active.slice(0, 3).map((t) => `${t.batch}/${t.id} ${t.title.slice(0, 80)}${t.est ? ` (Est ${t.est})` : " (no Est)"}`).join("; ");
    const plans = noPlan(state).slice(0, 3).map((t) => ` ${planWords(t)}`).join("");
    return { agent: `Clarus: in progress in ${name}: ${list}. If this prompt asks for other work, record it as a new task before the first change: ${howToRecord(root, several)}.${plans}${fix}` };
  }
  const agent = `Clarus: no task is in progress in ${name}, so work done now does not show in Clarus. If this prompt asks for a change to code or files, record it before the first change: ${howToRecord(root, several)}. If it is only a question, change nothing and record nothing.${fix}`;
  return { agent, ...(notes.told ? {} : { person: "Clarus · No batch or task for this work yet — Claude records it before it changes code." }) };
}

/** GUIDE-11: how old a count from Clarus may be and still be said: the token lives 12 hours, the work may be recorded since. */
const COUNT_MS = 2 * 3_600_000;
const earlierNow = (c) => {
  const e = c.config.sessions?.[c.repo]?.earlier;
  return e && Number.isInteger(e.commits) && Date.now() - (e.at ?? 0) < COUNT_MS ? e : undefined;
};
const countOf = (e, name) => `${e.commits === 1 ? "1 of your earlier commits" : `${e.commits} of your earlier commits`} on ${name} ${e.commits === 1 ? "is" : "are"} not recorded`;

/** REQUEST-7: the requests Clarus gave this person here and no task names yet (`(request <n>)` in a task's title on this branch). */
export function givenNow(c, state) {
  const kept = c.config.sessions?.[c.repo]?.given;
  if (!Array.isArray(kept)) return [];
  const named = new Set(state.open.flatMap((b) => b.items.flatMap((t) => [...String(t.title ?? "").matchAll(/\(request (\d{1,6})\)/g)].map((m) => m[1]))));
  return kept.filter((g) => /^\d{1,6}$/.test(String(g?.row)) && !named.has(String(g.row))).slice(0, 5);
}
const givenList = (given) => given.map((g) => `request ${g.row} (${String(g.by).replace(/[^\w.@-]/g, "")}, ${g.days === 0 ? "today" : g.days === 1 ? "1 day" : `${g.days} days`})`).join("; ");

/** REQUEST-7: the line under the start line while work given to the person waits. */
export function givenLine(given) {
  return given.length ? `\nClarus · Given to you, not started: ${givenList(given)} — say "start request ${given[0].row}" to Claude, or press Start in Clarus` : "";
}

/** REQUEST-7: once per session, what the agent tells its person about work given to them; it starts none by itself. */
export function givenWords(given, folder) {
  return `Clarus: work given to the person in Clarus waits, not started: ${givenList(given)}. At the end of this reply tell the person so in one line, in the language they write in, and ask whether to start one; start none until they say so. When they say which, read it as Clarus shows it (relay_answers with file docs/agent/triage/backlog.md) and record its task before the first change: relay_task with request "<number>"${folder ? ` and folder "${folder}"` : ""} (where devteam keeps the records: a task whose title ends with (request <number>)).`;
}

/** GUIDE-11: what the first prompt of a session tells the agent: say it, never do it. */
export function earlierWords(e, name, folder) {
  return `Clarus: ${countOf(e, name)} in Clarus. At the end of this reply tell the person so in one line, in the language they write in, and that one step records all of it: say "record all" here${e.url ? `, or press Record all at ${e.url}` : ", or press Record all in Clarus"}. Say it once. Do not record it by yourself: only when the person says to, call relay_record_all${folder ? ` with folder "${folder}"` : ""}.`;
}

/** HELPER-7: the plugin was updated under this session, which keeps the version it started with: the newer number, or undefined. */
export function updatedTo(dir) {
  try {
    const own = JSON.parse(readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8")).version;
    // PLUGIN-9: from the public marketplace clarus, else from relay (before the move).
    const all = JSON.parse(readFileSync(join(dir, "plugins/installed_plugins.json"), "utf8")).plugins ?? {};
    const list = all["clarus-link@clarus"] ?? all["clarus-link@relay"];
    const now = (Array.isArray(list) ? list : []).find((x) => x?.scope === "user")?.version;
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(now ?? "")) return undefined;
    const [a, b] = [own.split(".").map(Number), now.split(".").map(Number)];
    const i = a.findIndex((n, k) => n !== b[k]);
    return i >= 0 && a[i] < b[i] ? now : undefined;
  } catch {
    return undefined;
  }
}

/** DECIDE-11: what each waiting question asks, read from the record in this folder: Clarus sends the numbers only. */
function questionTitles(root, open) {
  let lines;
  try {
    lines = readFileSync(join(root, "docs/agent/triage/pending.md"), "utf8").split(/\r?\n/);
  } catch {
    return open.map((id) => `#${id}`);
  }
  const head = lines.findIndex((l, i) => l.includes("|") && isSeparator(lines[i + 1] ?? ""));
  const header = head < 0 ? [] : splitCells(lines[head]);
  const at = { id: col(header, "#"), finding: col(header, "Finding"), plain: col(header, "Plain") };
  const rows = new Map(at.id < 0 ? [] : lines.slice(head + 2).filter((l) => l.includes("|")).map((l) => splitCells(l)).map((c) => [plain(c[at.id] ?? ""), c]));
  return open.map((id) => {
    const c = rows.get(id);
    const said = [c?.[at.plain], c?.[at.finding]].map((x) => plain(x ?? "")).find((x) => x && x !== "—" && x !== "-");
    return said ? `#${id} "${said.length > 110 ? `${said.slice(0, 109)}…` : said}"` : `#${id}`;
  });
}

const NAMED_MAX = 6;
/** DECIDE-11: the questions that wait, and that an answer given here is sent to Clarus at once. `first`: once per session, the ones answered before. */
export function questionWords(root, open, { first = false, asked = false, folder } = {}) {
  const named = questionTitles(root, open.slice(0, NAMED_MAX)).join("; ");
  const more = open.length > NAMED_MAX ? ` and ${open.length - NAMED_MAX} more (docs/agent/triage/pending.md)` : "";
  const tool = `relay_answer${folder ? ` (folder "${folder}")` : ""}`;
  return `Clarus: ${asked ? "the person just answered you here. " : ""}${open.length === 1 ? "1 question waits" : `${open.length} questions wait`} for an answer in Clarus: ${named}${more}. ${asked ? "If what they said answers one of these" : "When the person answers one of these here, in this prompt or later"}, call ${tool} at once with its number and their answer in their own words: it closes the question in Clarus, and nobody has to answer it again on the web. Only what the person said; never answer one yourself.${first ? " If the record in this repo already holds the person's answer to one (a ledger ruling, a signed spec), tell them so in one line and ask whether to close it." : ""}`;
}

const START_WAIT_MS = 1500;
/** The other start hook (hook.mjs) asks Clarus at every session start: a held answer older than this is not yet its answer. */
const STALE_MS = 5_000;

/**
 * Proof matrix P7 (2026-12-15, spec U10): before the guide holds a turn because a task here still says in flight after a push,
 * it asks Clarus once (at most 800 ms) for the tasks it marks merged: one merged from another worktree or clone is finished.
 */
async function freshBeforeHold(mode, input, c, sid, cwd) {
  // DECIDE-11: asked at most once in 10 minutes at a prompt, once a minute after Claude asked the person something.
  if ((mode === "prompt" || mode === "asked") && !input.agent_id && c.repo && sid) {
    const { openQuestions } = await import("./lib.mjs");
    return { ...c, open: await openQuestions(c, mode === "asked" ? 60_000 : 600_000) };
  }
  if (mode !== "stop" || input.stop_hook_active || !c.repo || !sid || !readNotes(c.dir, sid).shipped) return c;
  const { sessionToken, context } = await import("./lib.mjs");
  await sessionToken(c.dir, c.config, c.repo, Date.now(), 800, 0);
  return context(cwd) ?? c;
}

/**
 * Spec 2026-12-15 U1, U2: why work in this folder is not recorded, for the person at the start; undefined when the folder is
 * not a repo with a remote (a scratch folder), or the computer never asked Clarus about it.
 */
function notRecordedLine(c, cwd, git) {
  if (!git(cwd, "rev-parse", "--show-toplevel") || !git(cwd, "remote")) return undefined;
  if (!c.repo) return `Clarus · Clarus reads GitHub repos only: work in ${(git(cwd, "rev-parse", "--show-toplevel") || cwd).split(sep).pop()} is not recorded.`;
  const held = c.config.sessions?.[c.repo];
  if (held && !held.token && held.why === "not-member") return `Clarus · Clarus follows ${c.repo}, but you are not on that project in Clarus, so your work here is not recorded. A Manager adds you in Clarus → Settings → People.`;
  if (held && !held.token) return `Clarus · Clarus does not follow ${c.repo}, so work here is not recorded. A Manager follows it in Clarus → Projects.`;
  return undefined;
}

/**
 * One repo's guide for one hook: its answer as JSON text, or undefined for none. `sid` keys this repo's notes in the session
 * (the session's id; with its folder's name beside it when the session holds several repos, spec 2026-12-15 U3).
 */
function guideOne(mode, input, c, root, sid, git) {
  // A subagent or a seat works for the lead: the lead's session is guided, never twice.
  if (input.agent_id && mode !== "lint") return;
  if (mode === "lint") {
    const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    if (typeof file !== "string") return;
    const said = lintFile(root, file);
    if (said) return hookOutput("PostToolUse", said);
    return;
  }
  if (!sid) return;
  const notes = readNotes(c.dir, sid);
  if (mode === "end") {
    rmSync(notesFile(c.dir, sid), { force: true });
    return undefined;
  }
  const state = recordState(root, c.config.sessions?.[c.repo]?.merged ?? []);
  if (mode === "start") {
    // GUIDE-6: one line for the person at each start (a resume, a clear, a compaction too); nothing for the agent.
    const line = startLine(c.repo, state, root, c.config.sessions?.[c.repo]?.plans ?? {});
    // §3a (spec 2026-12-15): the person's own commits here that no task holds, counted by Clarus at this session's token.
    // A count older than 2 hours is not shown: the token lives 12 hours, the work may be recorded since.
    const kept = c.config.sessions?.[c.repo];
    const n = Date.now() - (kept?.notRecordedAt ?? 0) < COUNT_MS ? kept?.notRecorded : undefined;
    // GUIDE-11: the earlier work counts those commits too, and names what records them: one line, not two.
    const before = earlierNow(c);
    const net = before ? `\nClarus · ${countOf(before, c.repo.split("/").pop())}. Say "record all" to Claude, or press Record all${before.url ? `: ${before.url}` : " in Clarus"}` : Number.isInteger(n) && n > 0 ? `\nClarus · ${n === 1 ? "1 of your commits" : `${n} of your commits`} on ${c.repo.split("/").pop()} ${n === 1 ? "is" : "are"} not recorded — see For you in Clarus` : "";
    return JSON.stringify({ systemMessage: line + net + givenLine(givenNow(c, state)) });
  }
  if (mode === "asked") return c.open?.length ? hookOutput("PostToolUse", { agent: questionWords(root, c.open, { asked: true, folder: input.several ? root.split(sep).pop() : undefined }) }) : undefined;
  if (mode === "prompt") {
    // GUIDE-2: the turn starts here: keep where the code stood, to see at Stop whether this turn changed it.
    const said = promptWords(root, state, notes, Boolean(input.several));
    // Spec 2026-12-15 U6: once per piece of work, not per session: a task recorded or moved since the last turn began lets the
    // refusal and the holds come again, each once, for the next work with no task.
    const marks = taskMarks(state);
    const moved = Array.isArray(notes.tasks) && notes.tasks.join("\n") !== marks.join("\n");
    const { gated, stopNoTask, stopShipped, ...kept } = notes;
    const base = moved ? kept : notes;
    const before = notes.earlierSaid ? undefined : earlierNow(c);
    // REQUEST-7: once per session while it waits; it goes when a task names it.
    const given = notes.givenSaid ? [] : givenNow(c, state);
    // HELPER-7: once per session and version.
    const found = updatedTo(c.dir);
    const newer = found && notes.updateSaid !== found ? found : undefined;
    // DECIDE-11: the questions that wait, at every prompt; the person reads once per session that the terminal will do.
    const waiting = c.open?.length ? questionWords(root, c.open, { first: !notes.questionsSaid, folder: input.several ? root.split(sep).pop() : undefined }) : undefined;
    const waitingLine = waiting && !notes.questionsSaid ? `Clarus · ${c.open.length === 1 ? "1 question waits" : `${c.open.length} questions wait`} in Decisions — answer here if you like: Claude records it in Clarus.` : undefined;
    writeNotes(c.dir, sid, { ...base, ...(waiting ? { questionsSaid: true } : {}), told: state.active.length ? false : base.told || Boolean(said.person), turn: snapshot(git, root), tasks: marks, shipped: false, ...(before ? { earlierSaid: true } : {}), ...(given.length ? { givenSaid: true } : {}), ...(newer ? { updateSaid: newer } : {}) });
    const agent = [said.agent, waiting, given.length && givenWords(given, input.several ? root.split(sep).pop() : undefined), before && earlierWords(before, c.repo.split("/")[1], input.several ? root.split(sep).pop() : undefined), newer && `Clarus: its plugin was updated to ${newer} on this computer; this session still runs the older one. At the end of this reply tell the person in one line, in the language they write in: type /reload-plugins, or start a new session, to use it here.`].filter(Boolean).join("\n");
    const person = [said.person, waitingLine, given.length && `Clarus · Given to you, not started: ${givenList(given)}`, newer && `Clarus was updated to ${newer}. Type /reload-plugins, or start a new session, to use it here.`].filter(Boolean).join("\n");
    return hookOutput("UserPromptSubmit", { agent, person });
  }
  if (mode === "gate") {
    // GUIDE-3: the first change with no task in progress is refused once, with the way to record it.
    const tool = input.tool_name;
    const cmd = String(input.tool_input?.command ?? "");
    if (tool === "Bash" && SHIPPED.test(cmd)) writeNotes(c.dir, sid, { ...notes, shipped: true });
    if (state.active.length || notes.gated || !gateOn(c.config, c.repo)) return;
    // U3: in a folder of several repos, a commit counts for a repo only when that repo holds changes outside its records.
    const change = tool === "Bash" ? COMMIT.test(cmd) && (!input.several || hasWork(git, root)) : isWork(root, input.tool_input?.file_path ?? input.tool_input?.notebook_path);
    if (!change) return;
    writeNotes(c.dir, sid, { ...readNotes(c.dir, sid), gated: true });
    const reason = `Clarus: no task is in progress in ${root.split(sep).pop()}, so this change would not show in Clarus. Record this work first: ${howToRecord(root, input.several)}. Then make the change again. (Clarus asks this once per session.)`;
    return JSON.stringify({ systemMessage: "Clarus · No task for this change yet — Claude records it first.", hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  }
  if (mode === "stop") {
    // GUIDE-4: once per reason per session, never in a chain.
    if (input.stop_hook_active || !gateOn(c.config, c.repo)) return;
    const worked = Array.isArray(notes.turn) && notes.turn.join("\n") !== snapshot(git, root).join("\n");
    let reason;
    let person;
    let key;
    // A task in progress when the turn began, or one recorded or moved in the turn, holds its work: finishing it is no gap.
    const held = state.active.length > 0 || (Array.isArray(notes.tasks) && notes.tasks.join("\n") !== taskMarks(state).join("\n"));
    if (worked && !held && !notes.stopNoTask) {
      key = "stopNoTask";
      reason = `Clarus: this turn changed code in ${root.split(sep).pop()}, but no task in Clarus holds the work. Record it now: ${howToRecord(root, input.several)}. Then tell the person in one line where it shows.`;
      person = "Clarus · This work has no task yet — Claude records it now.";
    } else if (notes.shipped && state.active.some((t) => t.state === "in-flight") && !notes.stopShipped) {
      key = "stopShipped";
      const t = state.active.find((x) => x.state === "in-flight");
      reason = `Clarus: this turn pushed or opened a pull request, and task ${t.batch}/${t.id} still says in flight. Set its State: \`PR #<n> open\` (or review) while the pull request waits, merged with its sha when it is in the default branch; then commit the record.`;
      person = `Clarus · Task ${t.id} still says in progress — Claude sets its state.`;
    } else if (worked && noPlan(state).length && !notes.stopNoPlan) {
      // GUIDE-4 amended 2026-12-22 (OWNER DECISION): a turn that worked while a task in hand has no plan file is held once.
      key = "stopNoPlan";
      const t = noPlan(state)[0];
      reason = `Clarus: ${planWords(t).replace(/^Task/, "task")} Then tell the person in one line that the plan is written.`;
      person = `Clarus · Task ${t.id} has no plan yet — Claude writes it.`;
    } else if (state.unread.length && !notes.stopUnread) {
      key = "stopUnread";
      reason = `Clarus: ${state.unread.length === 1 ? "1 line" : `${state.unread.length} lines`} of ${[...new Set(state.unread.map((u) => `${u.path} (line ${u.line})`))].join(", ")} cannot be read, so the board leaves ${state.unread.length === 1 ? "it" : "them"} out. Start each State with one of: ${STATE_WORDS}; keep the PR, sha and Jira after the word. Then commit the files.`;
      person = `Clarus · ${state.unread.length === 1 ? "1 line" : `${state.unread.length} lines`} in the plan cannot be read — Claude fixes ${state.unread.length === 1 ? "it" : "them"}.`;
    }
    if (!key) return;
    writeNotes(c.dir, sid, { ...notes, [key]: true });
    return JSON.stringify({ decision: "block", reason, systemMessage: person });
  }
}

async function main() {
  const mode = process.argv[2];
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  const { context, git, readConfig } = await import("./lib.mjs");
  const cwd = input.cwd ?? process.cwd();
  const top = git(cwd, "rev-parse", "--show-toplevel");
  // Spec 2026-12-15 U3: a session started in a folder that holds several repos guides each repo inside it that Clarus follows.
  if (!top) {
    let kids = childRepos(cwd).map((dir) => ({ dir, c: context(dir) })).filter((k) => k.c);
    if (!kids.length) return;
    // Proof matrix P6: the other start hook asks Clarus about each repo inside never asked: wait for its answers, as U5.
    const asked = (k) => k.c.config.sessions?.[k.c.repo] !== undefined || !k.c.repo || !k.c.config.device;
    if (mode === "start" && !kids.every(asked)) {
      for (let waited = 0; waited < START_WAIT_MS && !kids.every(asked); waited += 100) {
        await new Promise((r) => setTimeout(r, 100));
        kids = kids.map((k) => ({ dir: k.dir, c: context(k.dir) ?? k.c }));
      }
    }
    if (mode === "end") {
      for (const k of kids) rmSync(notesFile(k.c.dir, `${input.session_id}-${k.dir.split(sep).pop()}`), { force: true });
      return;
    }
    kids = await Promise.all(kids.map(async (k) => ({ dir: k.dir, c: followed(k.c.config, k.c.repo) ? await freshBeforeHold(mode, input, k.c, input.session_id && `${input.session_id}-${k.dir.split(sep).pop()}`, k.dir) : k.c })));
    const outs = kids.flatMap((k) => (followed(k.c.config, k.c.repo) ? [guideOne(mode, { ...input, cwd: k.dir, several: true }, k.c, k.dir, input.session_id && `${input.session_id}-${k.dir.split(sep).pop()}`, git)] : [])).filter(Boolean);
    if (mode === "start" && !input.agent_id) {
      const not = kids.filter((k) => !followed(k.c.config, k.c.repo)).map((k) => notRecordedLine(k.c, k.dir, git)).filter(Boolean);
      for (const line of not) outs.push(JSON.stringify({ systemMessage: line }));
    }
    const said = combined(mode, outs);
    if (said) process.stdout.write(said);
    return;
  }
  let c = context(cwd);
  if (!c) return;
  // Spec 2026-12-15 U5: at a folder's first session the other start hook is asking Clarus for its token: wait for its answer.
  if (mode === "start" && c.repo && !followed(c.config, c.repo) && c.config.sessions?.[c.repo] === undefined && c.config.device) {
    for (let waited = 0; waited < START_WAIT_MS && readConfig(c.dir).sessions?.[c.repo] === undefined; waited += 100) await new Promise((r) => setTimeout(r, 100));
    c = context(cwd) ?? c;
  }
  // Proof matrix P3, P7 (2026-12-15): the other start hook asks Clarus again at every start; the start
  // line waits for it (Clarus's merged tasks), at most START_WAIT_MS, and then goes on with what is held.
  const was = c.repo ? c.config.sessions?.[c.repo] : undefined;
  if (mode === "start" && was?.token && Date.now() - (was.at ?? 0) >= STALE_MS) {
    for (let waited = 0; waited < START_WAIT_MS && readConfig(c.dir).sessions?.[c.repo]?.at === was.at; waited += 100) await new Promise((r) => setTimeout(r, 100));
    c = context(cwd) ?? c;
  }
  // Only a repo Clarus follows is guided: paired for it, or given a session token for it. A computer paired once for every
  // folder must not hold work in the person's other projects; there the person is told once, at the start, why (U1, U2).
  if (!followed(c.config, c.repo)) {
    if (mode === "start" && !input.agent_id) {
      const said = notRecordedLine(c, cwd, git);
      if (said) process.stdout.write(JSON.stringify({ systemMessage: said }));
    }
    return;
  }
  c = await freshBeforeHold(mode, input, c, input.session_id, cwd);
  const said = guideOne(mode, input, c, top, input.session_id, git);
  if (said) process.stdout.write(said);
}

/** U3: the folders right inside `dir` that are git repos (not node_modules, not hidden). */
export function childRepos(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "node_modules" && !d.name.startsWith(".") && existsSync(join(dir, d.name, ".git")))
      .map((d) => join(dir, d.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * U3: several repos' answers to one hook as one. The lines for the person and the words for the agent join; a refusal or a
 * hold is the first one (the next comes at the next change or turn end).
 */
function combined(mode, outs) {
  if (!outs.length) return undefined;
  const parsed = outs.map((o) => JSON.parse(o));
  const first = parsed.find((o) => o.decision === "block" || o.hookSpecificOutput?.permissionDecision === "deny");
  if (first) return JSON.stringify(first);
  const person = parsed.map((o) => o.systemMessage).filter(Boolean).join("\n");
  const agent = parsed.map((o) => o.hookSpecificOutput?.additionalContext).filter(Boolean).join("\n");
  const event = parsed.find((o) => o.hookSpecificOutput?.hookEventName)?.hookSpecificOutput.hookEventName;
  return JSON.stringify({ ...(person ? { systemMessage: person } : {}), ...(agent && event ? { hookSpecificOutput: { hookEventName: event, additionalContext: agent } } : {}) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => {});

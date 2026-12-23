// RECORD-2 (spec docs/design/2026-11-17-client-wrapper-and-backlog-design.md L1, L2): where devteam is not used, the plugin
// writes Clarus's record format itself (a batch, a task's state, a backlog row) and commits only those files, never pushing.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PLAN_NOT_WRITTEN, childRepos, itemIdOf } from "./guide.mjs";

export { PLAN_NOT_WRITTEN };
import { overlayRecord } from "./overlay.mjs";

const BATCH_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,60}$/;
/** The state words Clarus reads (core `mapStateCell`); nothing else is written. */
const STATES = ["queue", "in flight", "merged", "parked", "dropped"];
const SHA = /^[0-9a-f]{7,40}$/i;
const TRIAGE_HEAD = "| # | Finding | Source | Lane | Sev | Filed | Class | Decision |\n|---|---|---|---|---|---|---|---|\n";

/** One line of a table cell: no pipes, no line breaks, no backticks. */
const cell = (v, max = 120) => String(v ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "/").replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, max);
/** The computer's own day (spec 2026-12-15 U12): a batch started at 05:00 in Jakarta carries that day, not UTC's. */
const day = (at) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** L2: devteam keeps the records here (its parameters file): the plugin writes none of them. */
const devteam = (root) => existsSync(join(root, "docs/agent/TEAM-PARAMS.md"));

const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

const branchOf = (root) => {
  try {
    return git(root, "branch", "--show-current");
  } catch {
    return "";
  }
};

/**
 * Commits only these files on the branch that is checked out, whatever it is. Never pushes (spec 2026-12-15 W1, owner: how a
 * developer works is theirs): the helper shows the record as Local before the push, GitHub after it. Another file the person
 * changed stays out of the commit. The branch's name, "" when none is checked out.
 *
 * WRITE-8 (spec 2026-12-21 §5): `fold` holds Clarus's changes made from this branch (`clarusChanges`). Those of these files
 * are written into them first, so they reach GitHub with the developer's own push, and the commit names what it took in
 * (`Clarus-Took: <ref head> <branch> <files>`): Clarus then gives way to this branch's later word on them.
 */
function commitRecord(root, files, subject, fold) {
  const branch = branchOf(root);
  let message = subject;
  if (fold?.sha && branch) {
    const took = [];
    for (const f of fold.changes ?? []) {
      if (f.from !== branch || !files.includes(f.path)) continue;
      const file = join(root, f.path);
      const now = existsSync(file) ? readFileSync(file, "utf8") : null;
      const text = overlayRecord(f.base, f.mine, now);
      if (text === null) continue;
      if (text !== now) write(root, f.path, text);
      took.push(f.path);
    }
    if (took.length) message += `\n\nClarus-Took: ${fold.sha} ${branch} ${took.join(" ")}`;
  }
  git(root, "add", "--", ...files);
  git(root, "commit", "-q", "-m", message, "--", ...files);
  return branch;
}

const ledgerPath = (id) => `docs/agent/LEDGER/${id}.md`;
const batchPath = (id) => `docs/plans/${id}/BATCH.md`;
const ledgerRow = (at, text) => `| ${day(at)} | state | ${text} |\n`;

/** `relay_batch_start`: a batch with every task in queue, its ledger and one row. */
export function startBatch(root, { id, title, items }, at = new Date(), fold = undefined) {
  if (devteam(root)) return { ok: false, why: "devteam" };
  if (typeof id !== "string" || !BATCH_ID.test(id)) return { ok: false, why: "id" };
  const tasks = (Array.isArray(items) ? items : []).map((x) => cell(x)).filter(Boolean).slice(0, 99);
  if (!tasks.length) return { ok: false, why: "items" };
  if (existsSync(join(root, batchPath(id)))) return { ok: false, why: "exists" };
  const rows = tasks.map((t, i) => `| ${String(i + 1).padStart(2, "0")} | ${t} | — | — | — | queue |`).join("\n");
  write(root, batchPath(id), `# Batch ${id} — ${cell(title) || id}\n\n> Written by Clarus's plugin · Ledger: \`${ledgerPath(id)}\`\n\n## Items\n\n| # | Item | Lane | Depends on | Seat | State |\n|---|---|---|---|---|---|\n${rows}\n`);
  write(root, ledgerPath(id), `# Ledger — batch ${id}\n\n| When | Kind | Row |\n|---|---|---|\n${ledgerRow(at, `batch started: ${tasks.length} tasks in queue`)}`);
  const files = [batchPath(id), ledgerPath(id)];
  commitRecord(root, files, `relay: batch ${id} started`, fold);
  return { ok: true, files };
}

/** `relay_item_state`: one task's State cell, a known word only (merged with its sha), and a ledger row. */
export function itemState(root, { batch, item, state, sha }, at = new Date(), fold = undefined) {
  if (devteam(root)) return { ok: false, why: "devteam" };
  if (typeof batch !== "string" || !BATCH_ID.test(batch) || !existsSync(join(root, batchPath(batch)))) return { ok: false, why: "batch" };
  if (!STATES.includes(state)) return { ok: false, why: "state" };
  if (sha !== undefined && !(typeof sha === "string" && SHA.test(sha))) return { ok: false, why: "sha" };
  const text = readFileSync(join(root, batchPath(batch)), "utf8");
  const lines = text.split("\n");
  const row = rowOf(lines, item);
  if (!row) return { ok: false, why: "item" };
  const value = sha ? `${state} \`${sha}\`` : state;
  setState(lines, row, value);
  write(root, batchPath(batch), lines.join("\n"));
  const ledger = join(root, ledgerPath(batch));
  writeFileSync(ledger, `${readFileSync(ledger, "utf8").replace(/\n?$/, "\n")}${ledgerRow(at, `task ${row.id}: ${value}`)}`);
  commitRecord(root, [batchPath(batch), ledgerPath(batch)], `relay: ${batch} task ${row.id} ${state}`, fold);
  return { ok: true };
}

/** The highest row number of every triage file. */
function lastRow(root) {
  const dir = join(root, "docs/agent/triage");
  if (!existsSync(dir)) return 0;
  let max = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".md")))
    for (const m of readFileSync(join(dir, f), "utf8").matchAll(/^\|\s*(\d+)\s*\|/gm)) max = Math.max(max, Number(m[1]));
  return max;
}

/** `relay_backlog_add`: a backlog row, with the number Clarus gives (GUIDE-10, `ask`), else after every row of the triage files. */
export async function addBacklog(root, { title, why }, at = new Date(), ask = async () => undefined, fold = undefined) {
  if (devteam(root)) return { ok: false, why: "devteam" };
  const finding = cell(title);
  if (!finding) return { ok: false, why: "title" };
  const rel = "docs/agent/triage/backlog.md";
  // Read again after the answer: another session may have written here meanwhile.
  const given = (await ask({ kind: "row" }, lastRow(root))) ?? 0;
  const row = String(Math.max(given, lastRow(root) + 1));
  const file = join(root, rel);
  const before = existsSync(file) ? readFileSync(file, "utf8").replace(/\n?$/, "\n") : `# Backlog\n\n${TRIAGE_HEAD}`;
  write(root, rel, `${before}| ${row} | ${finding} | ${cell(why) || "added from Clarus"} | design | P3 | ${day(at)} | feature |  |\n`);
  commitRecord(root, [rel], `relay: backlog row ${row}`, fold);
  return { ok: true, row };
}

/** GUIDE-7: an estimate in agent working hours: `2h`, `1.5h`, `30m`, `2` (hours). Undefined: not one. */
export function estimateOf(value) {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)?\s*$/i.exec(String(value ?? ""));
  if (!m) return undefined;
  const n = Number(m[1].replace(",", "."));
  const minutes = /^m/i.test(m[2] ?? "") ? n : n * 60;
  if (!(minutes > 0) || minutes > 60 * 200) return undefined;
  return minutes < 60 ? `${Math.round(minutes)}m` : `${Math.round((minutes / 60) * 10) / 10}h`;
}

const slug = (title) =>
  String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "work";

/** A task's plan file name, as devteam names it: `item-<NN>-<short-name>.md`. */
const planName = (item, name) => `item-${item}-${slug(name)}.md`;

/** An Items table of a BATCH.md, the first from line `from`: its header line index and its column names. */
function itemsTable(lines, from = 0) {
  for (let i = from; i < lines.length - 1; i++) {
    if (!lines[i].includes("|") || !/^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) continue;
    const head = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim().toLowerCase());
    if (head.includes("#") && head.includes("state")) return { at: i, head };
  }
  return undefined;
}

/** The cells of a table line; a `\|` inside a cell does not end it, and joining them with `|` gives the line back. */
const cellsOf = (l) => l.split(/(?<!\\)\|/);

/** Question 296: the Items row of a task, by its whole id as Clarus reads it (`01` is never `01.6`); undefined when none. */
function rowOf(lines, item) {
  const id = typeof item === "string" ? itemIdOf(item) : undefined;
  if (!id) return undefined;
  for (let t = itemsTable(lines); t; t = itemsTable(lines, t.at + 2)) {
    for (let i = t.at + 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) {
      const cells = cellsOf(lines[i].trimEnd().replace(/(?<!\\)\|$/, ""));
      // A row with another number of cells does not read in Clarus, so nothing is written into it.
      if (cells[0] === "" && cells.length === t.head.length + 1 && itemIdOf(cells[t.head.indexOf("#") + 1]) === id) return { at: i, id, head: t.head };
    }
  }
  return undefined;
}

/** Writes a row's State cell, and nothing else of the line. */
function setState(lines, row, value) {
  const cells = cellsOf(lines[row.at]);
  cells[row.head.indexOf("state") + 1] = ` ${value} `;
  lines[row.at] = cells.join("|");
}

/** The Items table gains an Est column before State (written by the plugin only: no devteam file reaches here). */
function withEst(lines, t) {
  if (t.head.includes("est")) return t;
  const s = t.head.indexOf("state");
  let i = t.at;
  for (; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) {
    const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|");
    cells.splice(s, 0, i === t.at ? " Est " : i === t.at + 1 ? "---" : " — ");
    lines[i] = `|${cells.join("|")}|`;
  }
  return { at: t.at, head: [...t.head.slice(0, s), "est", ...t.head.slice(s)] };
}

/**
 * Question 294: a file as every branch git knows here holds it, the branches of GitHub (as last fetched) included; each text
 * once, no network. One call reads them all, so a repo with hundreds of branches costs no more than one with two.
 */
function onEveryBranch(root, path) {
  const ask = (args, lines) => execFileSync("git", ["-C", root, "cat-file", ...args], { input: `${lines.join("\n")}\n`, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
  try {
    const refs = git(root, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes").split("\n").filter(Boolean);
    if (!refs.length) return [];
    const found = ask(["--batch-check=%(objecttype) %(objectname)"], refs.map((r) => `${r}:${path}`)).toString("utf8").split("\n");
    const blobs = [...new Set(found.flatMap((l) => /^blob ([0-9a-f]{40,64})$/.exec(l)?.[1] ?? []))];
    return blobs.length ? ask(["--batch=%(objectname)"], blobs).toString("utf8").split(/^[0-9a-f]{40,64}\n/m).slice(1) : [];
  } catch {
    return [];
  }
}

/** The highest task number of a BATCH.md's Items tables (`03.2` counts as 3); 0 when none. */
function lastTask(text) {
  const lines = text.split("\n");
  let max = 0;
  for (let t = itemsTable(lines); t; t = itemsTable(lines, t.at + 2))
    for (let i = t.at + 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) max = Math.max(max, Number(/^\|\s*#?(\d+)/.exec(lines[i])?.[1] ?? 0));
  return max;
}

const ledgerOf = (text, id) => /Ledger:\s*`([^`]+)`/.exec(text)?.[1] ?? ledgerPath(id);

/**
 * GUIDE-7 `relay_task`: one task in flight with its estimate, in the newest open batch on this branch, else in a new batch
 * `<today>-<short-title>`; a ledger row; only those files committed. Its number comes after every number the batch has on any
 * branch here or fetched from GitHub (question 294), so two branches do not give one number to two tasks; Clarus gives it when
 * it answers (GUIDE-10, `ask`), past the ones other people have not pushed.
 */
export async function recordTask(root, { title, estimate, why, plan, request }, at = new Date(), ask = async () => undefined, fold = undefined) {
  if (devteam(root)) return { ok: false, why: "devteam" };
  const name = cell(title, 100).replace(/\s*\(request \d+\)\s*$/, "");
  if (!name) return { ok: false, why: "title" };
  // REQUEST-8: the task names the request it does at the end of its title; Clarus then shows the request as started.
  const req = request === undefined || request === null || request === "" ? "" : String(request).trim();
  if (req && !/^\d{1,6}$/.test(req)) return { ok: false, why: "request" };
  const named = req ? `${name} (request ${req})` : name;
  const est = estimateOf(estimate);
  if (!est) return { ok: false, why: "estimate" };
  const { recordState } = await import("./guide.mjs");
  const open = recordState(root).open.at(-1);
  let id;
  let item;
  if (open) {
    id = open.id;
    const here = () => readFileSync(join(root, batchPath(id)), "utf8");
    const last = () => Math.max(...[here(), ...onEveryBranch(root, batchPath(id))].map(lastTask));
    const given = (await ask({ kind: "task", batch: id }, last())) ?? 0;
    // Read again after the answer: another session may have written here meanwhile.
    item = String(Math.max(given, last() + 1)).padStart(2, "0");
    const text = here();
    const lines = text.split("\n");
    const t = withEst(lines, itemsTable(lines));
    let end = t.at + 2;
    while (end < lines.length && lines[end].includes("|") && lines[end].trim()) end++;
    const cells = t.head.map((h) => ({ "#": item, item: `${named} — \`${planName(item, name)}\``, lane: "small", est, state: "in flight" })[h] ?? "—");
    lines.splice(end, 0, `| ${cells.join(" | ")} |`);
    write(root, batchPath(id), lines.join("\n"));
  } else {
    const base = `${day(at)}-${slug(name)}`;
    id = base;
    for (let n = 2; existsSync(join(root, batchPath(id))) || onEveryBranch(root, batchPath(id)).length; n++) id = `${base}-${n}`;
    item = "01";
    write(root, batchPath(id), `# Batch ${id} — ${name}\n\n> Written by Clarus's plugin · Ledger: \`${ledgerPath(id)}\`\n\n## Items\n\n| # | Item | Lane | Depends on | Seat | Est | State |\n|---|---|---|---|---|---|---|\n| 01 | ${named} — \`${planName(item, name)}\` | small | — | — | ${est} | in flight |\n`);
  }
  // GUIDE-7 amended 2026-12-22 (OWNER DECISION): the task's plan in its own file, named in the row; Clarus shows it on the task's page.
  const planFile = `docs/plans/${id}/${planName(item, name)}`;
  const body = String(plan ?? "").trim().slice(0, 8000) || PLAN_NOT_WRITTEN;
  write(root, planFile, `# Task ${item} — ${name}\n\n${body}\n${cell(why) ? `\n## Why\n\n${cell(why)}\n` : ""}`);
  const ledger = ledgerOf(readFileSync(join(root, batchPath(id)), "utf8"), id);
  const before = existsSync(join(root, ledger)) ? readFileSync(join(root, ledger), "utf8").replace(/\n?$/, "\n") : `# Ledger — batch ${id}\n\n| When | Kind | Row |\n|---|---|---|\n`;
  write(root, ledger, `${before}${ledgerRow(at, `task ${item}: in flight, Est ${est} (relay_task)${cell(why) ? `: ${cell(why)}` : ""}`)}`);
  const branch = commitRecord(root, [batchPath(id), ledger, planFile], `relay: ${id} task ${item} in flight`, fold);
  return { ok: true, batch: id, item, est, branch, plan: planFile };
}

const TASK_STATES = ["in flight", "review", "merged", "parked"];

/** GUIDE-7 `relay_task_state`: a task's State as Clarus reads it (a pull request named in it), a ledger row, committed. */
export function taskState(root, { batch, item, state, sha, pr }, at = new Date(), fold = undefined) {
  if (devteam(root)) return { ok: false, why: "devteam" };
  if (typeof batch !== "string" || !BATCH_ID.test(batch) || !existsSync(join(root, batchPath(batch)))) return { ok: false, why: "batch" };
  if (!TASK_STATES.includes(state)) return { ok: false, why: "taskState" };
  if (sha !== undefined && !(typeof sha === "string" && SHA.test(sha))) return { ok: false, why: "sha" };
  const n = pr === undefined ? undefined : Number(String(pr).replace(/^#/, ""));
  if (pr !== undefined && !(Number.isInteger(n) && n > 0)) return { ok: false, why: "pr" };
  const text = readFileSync(join(root, batchPath(batch)), "utf8");
  const lines = text.split("\n");
  const row = rowOf(lines, item);
  if (!row) return { ok: false, why: "item" };
  const word = state === "review" ? (n ? `PR #${n} open` : "review") : state === "merged" && n ? `PR #${n} merged` : state;
  const value = sha ? `${word} \`${sha}\`` : word;
  setState(lines, row, value);
  write(root, batchPath(batch), lines.join("\n"));
  const ledger = ledgerOf(text, batch);
  const before = existsSync(join(root, ledger)) ? readFileSync(join(root, ledger), "utf8").replace(/\n?$/, "\n") : `# Ledger — batch ${batch}\n\n| When | Kind | Row |\n|---|---|---|\n`;
  write(root, ledger, `${before}${ledgerRow(at, `task ${row.id}: ${value}`)}`);
  const branch = commitRecord(root, [batchPath(batch), ledger], `relay: ${batch} task ${row.id} ${word}`, fold);
  return { ok: true, branch };
}

/**
 * Proof matrix P5 (2026-12-15): the repo a record tool writes in: the session's own repo; in a folder of several repos, the one
 * `folder` names (the only one when there is one), else why not.
 */
export function recordRoot(cwd, folder) {
  let here;
  try {
    here = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    here = "";
  }
  if (here) return { root: here };
  const kids = childRepos(cwd);
  const want = typeof folder === "string" ? folder.trim().replace(/^\.\//, "").replace(/\/+$/, "") : "";
  const hit = want ? kids.find((k) => basename(k) === want) : kids.length === 1 ? kids[0] : undefined;
  if (hit) return { root: hit };
  if (!kids.length) return { why: "This folder is not a git repo: the records live in the project's repo." };
  return { why: `This folder holds several repos: call again with folder set to the repo the work is in, one of: ${kids.map((k) => basename(k)).join(", ")}.` };
}

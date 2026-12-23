// RECORD-3 (spec docs/design/2026-11-17-client-wrapper-and-backlog-design.md P1, P2; question 237, owner 2026-11-19): the
// plugin writes the browser check (walk.json and its pictures) and the report to sign off (glance.md) into the records repo
// and commits them on the branch that is checked out; it never pushes (spec 2026-12-15 W1: the person pushes when they do).
// No picture passes through Clarus's server; Clarus reads them like any record, Local through the helper before the push.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { itemIdOf } from "./guide.mjs";

const BATCH_ID = /^[\w.-]{1,80}$/;
const VERDICTS = ["pass", "fail", "not-run"];
const PICTURE = /^\.(png|jpe?g|webp)$/i;
const PICTURE_MAX = 1_000_000;
const STEPS_MAX = 40;
const SUMMARY_MAX = 20_000;

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const line = (v, max = 300) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
const evidence = (batch, item) => `docs/evidence/${batch}/${item}`;

/** Commits only these files on the branch that is checked out. Never pushes (spec 2026-12-15 W1). */
function commit(root, files, subject) {
  git(root, "add", "--", ...files);
  git(root, "commit", "-q", "-m", subject, "--", ...files);
}

/** The task's id as Clarus reads it (never a path), when the batch and the id are good ones. */
const idOf = (batch, item) => (typeof batch === "string" && BATCH_ID.test(batch) && !batch.startsWith(".") && typeof item === "string" ? itemIdOf(item) : undefined);

/**
 * `relay_walk_step`: one step of a browser check. Each step is kept beside walk.json (its picture copied as step-NN.<ext>);
 * when `step` is `of`, walk.json is written whole and the check is committed and pushed.
 */
export function walkStep(root, s, at = new Date()) {
  const item = idOf(s.batch, s.item);
  if (!item) return { ok: false, why: "batch" };
  const n = Number(s.step);
  const of = Number(s.of);
  if (!Number.isInteger(n) || !Number.isInteger(of) || n < 1 || of < n || of > STEPS_MAX) return { ok: false, why: "step" };
  if (!VERDICTS.includes(s.verdict)) return { ok: false, why: "verdict" };
  if (s.verdict === "not-run" && !line(s.why)) return { ok: false, why: "reason" };
  if (s.picture !== undefined) {
    const ok = typeof s.picture === "string" && existsSync(s.picture) && PICTURE.test(extname(s.picture)) && statSync(s.picture).size <= PICTURE_MAX;
    if (!ok) return { ok: false, why: "picture" };
  }
  const dir = evidence(s.batch, item);
  mkdirSync(join(root, dir), { recursive: true });
  // The steps so far wait inside .git: never tracked, never shown as a change in the person's repo.
  const gitDir = git(root, "rev-parse", "--absolute-git-dir");
  const draftPath = join(gitDir, `clarus-walk-${s.batch}-${item}.json`);
  const steps = existsSync(draftPath) ? JSON.parse(readFileSync(draftPath, "utf8")) : [];
  const image = s.picture ? `step-${String(n).padStart(2, "0")}${extname(s.picture).toLowerCase()}` : undefined;
  if (image) copyFileSync(s.picture, join(root, dir, image));
  const step = { n, action: line(s.action), assert: line(s.assert), verdict: s.verdict, ...(s.verdict === "not-run" ? { why: line(s.why) } : {}), ...(image ? { image } : {}), behavior: (Array.isArray(s.behavior) ? s.behavior : []).map((b) => line(b, 40)).filter(Boolean).slice(0, 10) };
  const kept = [...steps.filter((x) => x.n !== n), step].sort((a, b) => a.n - b.n);
  if (n < of) {
    writeFileSync(draftPath, JSON.stringify(kept));
    return { ok: true, written: false };
  }
  const walk = {
    item,
    batch: s.batch,
    sha: git(root, "rev-parse", "HEAD"),
    ...(s.build === "dev" || s.build === "production" ? { build: s.build } : {}),
    browser: line(s.browser, 40) || "unknown",
    viewport: { w: Number(s.viewport?.w) || 0, h: Number(s.viewport?.h) || 0 },
    at: at.toISOString(),
    steps: kept,
  };
  writeFileSync(join(root, dir, "walk.json"), `${JSON.stringify(walk, null, 2)}\n`);
  const files = [`${dir}/walk.json`, ...kept.filter((x) => x.image).map((x) => `${dir}/${x.image}`)];
  commit(root, files, `relay: browser check ${s.batch}/${item}`);
  writeFileSync(draftPath, "[]");
  return { ok: true, written: true };
}

/** `relay_signoff`: the report to sign off, `glance.md`, committed alone, never pushed. */
export function signoff(root, { batch, item: task, summary }, at = new Date()) {
  const item = idOf(batch, task);
  if (!item) return { ok: false, why: "batch" };
  const text = String(summary ?? "").slice(0, SUMMARY_MAX).trim();
  if (!text) return { ok: false, why: "summary" };
  const rel = `${evidence(batch, item)}/glance.md`;
  mkdirSync(join(root, evidence(batch, item)), { recursive: true });
  writeFileSync(join(root, rel), `${text}\n`);
  commit(root, [rel], `relay: report to sign off ${batch}/${item} (${at.toISOString().slice(0, 10)})`);
  return { ok: true };
}

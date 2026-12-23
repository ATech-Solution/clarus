#!/usr/bin/env node
// AGENTS-7: one usage reading for Relay, from the subscription's own answer. Started detached by a hook; always exits 0.
import { homedir } from "node:os";
import { join } from "node:path";
import { budget, context, forgetSession, holdUsage, keepReading, oauthToken, planOf, post, readingFromUsage, sessionToken } from "./lib.mjs";

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

async function main() {
  const [cwd, sessionId] = process.argv.slice(2);
  const c = context(cwd ?? process.cwd());
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const token = oauthToken(dir);
  if (!c || !token || typeof sessionId !== "string" || !sessionId) return;
  const res = await fetch(USAGE_URL, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
  if (res.status === 429) {
    // Never retried: the next ask waits for the server's own word, at least the usual gap.
    const wait = Number(res.headers.get("retry-after")) || 300;
    holdUsage(dir, Date.now() + Math.max(300, wait) * 1000);
    return;
  }
  if (!res.ok) return;
  const usage = readingFromUsage(await res.json());
  if (!usage) return;
  // AGENTS-11: kept here, percentages and times only, so the next tool step of a session past a stop is told.
  keepReading(dir, usage);
  const reading = { ...usage, ...planOf(dir) };
  const left = budget(3000);
  const session = await sessionToken(c.dir, c.config, c.repo, Date.now(), left());
  if (session && (await post(c.config.hub, "/api/link/signals", { kind: "quota.reading", sessionId, ...reading }, session, left())) === 401) forgetSession(c.dir, c.repo);
}

main().catch(() => {});

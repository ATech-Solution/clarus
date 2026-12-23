// WRITE-8 (spec 2026-12-21 §4, §5): the plugin's copy of core's `overlayRecord` (core/src/record-overlay.ts), so a record
// commit of the plugin holds Clarus's changes exactly as Clarus shows them. `test/overlay.test.mjs` holds the two alike.
//
// - A line only Clarus changed shows Clarus's word; a line only the place changed shows the place's.
// - A line both changed (or the place took out) keeps the place's: the project's later word wins.
// - Insertions of both sides at one spot are both kept, the place's first, unless Clarus's replace the line before them;
//   the same line inserted by both is kept once.

const split = (text) => text.split("\n");

/** Longest common subsequence of a and b, as index pairs, in order; prefix and suffix trimmed. */
function lcs(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  const at = (i, j) => dp[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i * w + j] = a[start + i] === b[start + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  const pairs = [];
  for (let k = 0; k < start; k++) pairs.push([k, k]);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      pairs.push([start + i, start + j]);
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}

/** One side as edits of the base: which base lines it keeps, what it inserts in each gap. */
function sideOf(base, side) {
  const kept = base.map(() => false);
  const ins = Array.from({ length: base.length + 1 }, () => []);
  let j = 0;
  for (const [bi, si] of [...lcs(base, side), [base.length, side.length]]) {
    for (; j < si; j++) ins[bi]?.push(side[j] ?? "");
    if (bi < base.length) kept[bi] = true;
    j = si + 1;
  }
  return { kept, ins };
}

function merge(base, mine, now) {
  const m = sideOf(base, mine);
  const c = sideOf(base, now);
  const out = [];
  for (let g = 0; g <= base.length; g++) {
    const im = m.ins[g] ?? [];
    const ic = c.ins[g] ?? [];
    const prev = g - 1;
    const bothTookPrev = prev >= 0 && !m.kept[prev] && !c.kept[prev];
    const mineReplacesPrev = prev >= 0 && !m.kept[prev];
    if (bothTookPrev) out.push(...ic);
    else if (!ic.length) out.push(...im);
    else if (!im.length) out.push(...ic);
    else {
      const extra = im.filter((l) => !ic.includes(l));
      out.push(...(mineReplacesPrev ? [...extra, ...ic] : [...ic, ...extra]));
    }
    if (g < base.length && m.kept[g] && c.kept[g]) out.push(base[g] ?? "");
  }
  return out;
}

/** The place's file with Clarus's change on top; `base` null: Clarus made it; `mine` null: Clarus took it out; `now` null: no such file here. */
export function overlayRecord(base, mine, now) {
  if (mine === base) return now;
  if (now === base) return mine;
  if (now === mine) return now;
  if (now === null || mine === null) return now;
  return merge(split(base ?? ""), split(mine), split(now)).join("\n");
}

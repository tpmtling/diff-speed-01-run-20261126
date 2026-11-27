// A faster drop-in for makefun-diff 1.0.0: run(input) returns exactly the patch
// makefun-diff returns for { old, new }, as one string. Hand-written from the
// rule in the kit's RULES.txt (common prefix, then common suffix, then Myers's
// greedy search with the deletion-on-tie rule, then the makefun-diff/1 patch
// format with 3 lines of context). Nothing here is copied from the reference.
//
// Where the speed comes from, compared with the reference's object-per-step
// search: every line is interned once to a small integer, so all equality
// tests are integer compares; the search keeps its furthest-reached x per
// diagonal in flat Int32Arrays (one per edit distance, kept for the walk
// back); and no object is allocated per state. The path the search finds is
// the reference's path by construction: same candidates, same tie-break,
// same snake rule, same first-reaching order.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** A text's lines, each keeping its "\n" except a last line without one. */
function tokenize(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) lines.push(text.slice(start));
      return lines;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
}

/** Intern both line arrays to integer ids through one shared map. */
function intern(oldLines, newLines) {
  const ids = new Map();
  const table = [];
  const toIds = (lines) => {
    const out = new Int32Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let id = ids.get(line);
      if (id === undefined) {
        id = table.length;
        ids.set(line, id);
        table.push(line);
      }
      out[i] = id;
    }
    return out;
  };
  return [toIds(oldLines), toIds(newLines)];
}

/**
 * The edit runs of the middle (after prefix/suffix trimming) as
 * [kind, count] pairs in order, kind one of KEEP/DELETE/INSERT.
 * The search is Myers's greedy search on integer line ids; the walk back
 * replays the reference's choices from the stored V arrays.
 */
function editRuns(a, b, n, m) {
  // The d = 0 snake from the origin.
  const v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  v0[0] = x;
  const vs = [v0];
  let d = 0;
  let k = 0;
  if (x < n || y < m) {
    outer: for (d = 1; d <= n + m; d++) {
      const prev = vs[d - 1];
      const cur = new Int32Array(2 * d + 1);
      // Running indexes into prev/cur: as kk steps by 2, each moves by 2.
      let piDel = -2; // prev index of diagonal kk - 1
      let piIns = 0; // prev index of diagonal kk + 1
      let ci = 0; // cur index of diagonal kk
      for (let kk = -d; kk <= d; kk += 2, piDel += 2, piIns += 2, ci += 2) {
        // Candidates from d - 1: deletion from diagonal kk - 1, insertion
        // from diagonal kk + 1. A candidate is out when its diagonal does
        // not exist at d - 1, its path does not exist, or it would step
        // past the end of its text.
        let byDel = -2;
        let byIns = -2;
        if (kk > -d) {
          const xd = prev[piDel];
          if (xd >= 0 && xd < n) byDel = xd;
        }
        if (kk < d) {
          const xi = prev[piIns];
          if (xi >= 0 && xi - (kk + 1) < m) byIns = xi - 1;
        }
        if (byDel === -2 && byIns === -2) {
          cur[ci] = -1;
          continue;
        }
        // The deletion when both reach the same point into the old text.
        let xx = byDel >= byIns ? byDel + 1 : byIns + 1;
        let yy = xx - kk;
        const lim = n - xx < m - yy ? n - xx : m - yy;
        let s = 0;
        while (s < lim && a[xx + s] === b[yy + s]) s++;
        xx += s;
        yy += s;
        cur[ci] = xx;
        if (xx >= n && yy >= m) {
          k = kk;
          break outer;
        }
      }
      vs.push(cur);
    }
  }

  // Walk back from the end, replaying each level's choice. At level dd the
  // pre-snake x is recomputed from vs[dd - 1] with the same rule, so the
  // snake walked back is exactly the snake walked forward.
  const rev = [];
  let cx = n;
  let cy = m;
  let ck = k;
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  for (let dd = d; dd >= 1; dd--) {
    const prev = vs[dd - 1];
    let byDel = -2;
    let byIns = -2;
    if (ck > -dd) {
      const xd = prev[ck - 1 + (dd - 1)];
      if (xd >= 0 && xd < n) byDel = xd;
    }
    if (ck < dd) {
      const xi = prev[ck + 1 + (dd - 1)];
      if (xi >= 0 && xi - (ck + 1) < m) byIns = xi - 1;
    }
    const xPost = (byDel >= byIns ? byDel : byIns) + 1;
    push(KEEP, cx - xPost);
    cx = xPost;
    cy = xPost - ck;
    if (byDel >= byIns) {
      push(DELETE, 1);
      cx -= 1;
      ck -= 1;
    } else {
      push(INSERT, 1);
      cy -= 1;
      ck += 1;
    }
  }
  push(KEEP, cx);
  rev.reverse();
  return rev;
}

/** One patch line: its op, the line, a newline, and "%" when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldLines = tokenize(input.old);
  const newLines = tokenize(input.new);
  const n = oldLines.length;
  const m = newLines.length;
  const [a, b] = intern(oldLines, newLines);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const mid = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix);
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldLines[at]));
  }
  return out.join('');
}

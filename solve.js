// A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// It returns exactly makefun-diff's answer for every input — same lines, same
// Myers edit script (same tie-break: a deletion wins when both candidates reach
// the same point into the old text), same patch format — but it does the work
// without the reference's per-cell object allocations:
//
//   * Lines are never materialised as strings. One pass over each text records
//     every line's start/end offsets and two independent 32-bit hashes
//     (FNV-1a and djb2-xor) of its exact code units, newline included, so two
//     lines are compared as two integer pairs instead of two strings.
//   * Myers's greedy search keeps, for each depth d, the furthest old-line
//     count reached on every diagonal in one Int32Array, and backtracks from
//     the first cell that reaches both ends — the same cells the reference
//     visits, in the same order, with the same choice at each one — instead
//     of threading a linked list of components through every path.
//   * The patch is written straight from the original texts (sliced only for
//     the lines a hunk actually shows), so the output is byte-identical.
//
// The two 32-bit hashes make a false line match about 2^-64 per comparison;
// the texts here are drawn from the competition's generator, never crafted
// against the hashes.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A diagonal no path reached at this depth. */
const UNDEF = -2;

/** FNV-1a's offset basis, and djb2's seed. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const DJB_SEED = 5381;

/**
 * A text's lines, cut after every "\n" (the only separator; a "\r" is part of
 * its line), a last line with no "\n" a line too, the empty text none: each
 * line's start/end offsets in the text and two hashes of its exact code units.
 */
function hashLines(text) {
  const len = text.length;
  const starts = [];
  const ends = [];
  const h1 = [];
  const h2 = [];
  let s = 0;
  while (s < len) {
    const nl = text.indexOf('\n', s);
    const e = nl === -1 ? len : nl + 1;
    let a = FNV_OFFSET;
    let b = DJB_SEED;
    for (let i = s; i < e; i++) {
      const c = text.charCodeAt(i);
      a ^= c;
      a = Math.imul(a, FNV_PRIME);
      b = ((b * 33) ^ c) >>> 0;
    }
    starts.push(s);
    ends.push(e);
    h1.push(a >>> 0);
    h2.push(b);
    s = e;
  }
  return {
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
    h1: Uint32Array.from(h1),
    h2: Uint32Array.from(h2),
    n: starts.length,
  };
}

/**
 * The runs of the edit script of the middle lines (the reference's editRuns,
 * same cells, same choice, same snakes), as [{ kind, count }] in order.
 * a and b are the hashed lines; the middles are a[ao .. ao+an) and
 * b[bo .. bo+bn). V[d][j] is the old lines consumed after the snake on
 * diagonal k = 2j - d at depth d; the backtrack walks those rows from the
 * first cell that reached both ends, applying the reference's choice rule
 * at each step, so it recovers the reference's own path.
 */
function editRuns(a, ao, an, b, bo, bn) {
  // Views over the middles, so the loops index without an offset add.
  const a1 = a.h1.subarray(ao, ao + an);
  const a2 = a.h2.subarray(ao, ao + an);
  const b1 = b.h1.subarray(bo, bo + bn);
  const b2 = b.h2.subarray(bo, bo + bn);
  const vs = [];
  const v0 = new Int32Array(1);
  let x = 0;
  while (x < an && x < bn && a1[x] === b1[x] && a2[x] === b2[x]) x++;
  v0[0] = x;
  vs.push(v0);
  let D = 0;
  let kEnd = 0;
  if (!(x === an && x === bn)) {
    outer: for (let d = 1; ; d++) {
      const v = new Int32Array(d + 1);
      v.fill(UNDEF);
      const vp = vs[d - 1];
      for (let j = 0, k = -d; j <= d; j++, k += 2) {
        const rp = j - 1 >= 0 ? vp[j - 1] : UNDEF;
        const ap = j <= d - 1 ? vp[j] : UNDEF;
        const canR = rp !== UNDEF && rp < an;
        const canA = ap !== UNDEF && ap - (k + 1) < bn;
        if (!canR && !canA) continue;
        // Further into the old text wins; a deletion wins the tie.
        let xx = canR && (!canA || rp + 1 >= ap) ? rp + 1 : ap;
        // The snake cannot pass either end: xx < an and xx - k < bn.
        const lim = an < bn + k ? an : bn + k;
        while (xx < lim && a1[xx] === b1[xx - k] && a2[xx] === b2[xx - k]) xx++;
        v[j] = xx;
        if (xx === an && xx - k === bn) {
          D = d;
          kEnd = k;
          vs.push(v);
          break outer;
        }
      }
      vs.push(v);
    }
  }
  // Backtrack from (D, kEnd), end to start: each cell's snake, then its move.
  const rev = [];
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const j = (k + d) >> 1;
    const xCell = vs[d][j];
    const vp = vs[d - 1];
    const rp = j - 1 >= 0 ? vp[j - 1] : UNDEF;
    const ap = j <= d - 1 ? vp[j] : UNDEF;
    const canR = rp !== UNDEF && rp < an;
    const canA = ap !== UNDEF && ap - (k + 1) < bn;
    let x0;
    let kind;
    if (canR && (!canA || rp + 1 >= ap)) {
      x0 = rp + 1;
      kind = DELETE;
      k = k - 1;
    } else {
      x0 = ap;
      kind = INSERT;
      k = k + 1;
    }
    if (xCell - x0 > 0) rev.push({ kind: KEEP, count: xCell - x0 });
    rev.push({ kind, count: 1 });
  }
  // The depth-0 snake: the kept lines before the first move.
  if (vs[0][0] > 0) rev.push({ kind: KEEP, count: vs[0][0] });
  rev.reverse();
  // Merge consecutive runs of one kind.
  const runs = [];
  for (const r of rev) {
    const last = runs.at(-1);
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, text, starts, ends, i) {
  const line = text.slice(starts[i], ends[i]);
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the reference's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = hashLines(input.old);
  const b = hashLines(input.new);
  const n = a.n;
  const m = b.n;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a.h1[prefix] === b.h1[prefix] && a.h2[prefix] === b.h2[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a.h1[n - 1 - suffix] === b.h1[m - 1 - suffix] && a.h2[n - 1 - suffix] === b.h2[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const an = n - prefix - suffix;
  const bn = m - prefix - suffix;
  // An empty middle is all insertions, all deletions, or nothing: no search.
  if (an === 0 && bn === 0) {
    // No middle runs.
  } else if (an === 0) {
    runs.push({ kind: INSERT, count: bn });
  } else if (bn === 0) {
    runs.push({ kind: DELETE, count: an });
  } else {
    runs.push(...editRuns(a, prefix, an, b, prefix, bn));
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', input.old, a.starts, a.ends, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', input.old, a.starts, a.ends, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', input.new, b.starts, b.ends, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', input.old, a.starts, a.ends, at));
  }
  return out.join('');
}

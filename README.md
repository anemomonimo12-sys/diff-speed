# Diff Speed

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns exactly
makefun-diff's patch for every `{ old, new }` input, but without the
reference's per-cell object allocations. Lines are compared by two
independent 32-bit hashes of their exact code units (no strings are
materialised), Myers's greedy search keeps one Int32Array per depth and
backtracks from the first cell that reaches both ends, and the patch is
written straight from the original texts.

Run: `node main.ts` (reads `/input/cases.json`, writes `/output/answers.json`).

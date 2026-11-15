# 0017. The gate asserts counts, and the profiler measures against its own history

- **Date:** 2026-11-15
- **Status:** accepted

## Context

Some regressions only show as a number that drifts: a render that gets slower, a churn that
leaves the heap a little larger each time. A threshold on such a number in the gate fails for no
reason on a busy machine, and a step that fails for no reason gets blessed or deleted, along with
the honest coverage beside it. A number with nothing to compare it to tells nobody anything. Mulch
settled this in its records 0050 and 0051.

## Decision

**The gate asserts only discrete counts**: live objects of a prototype, events, frames, clicks. A
continuous number (heap bytes, wall-clock milliseconds, frame times, load ratios) is printed by
`./scripts/profile` and asserted nowhere.

The one exception is a release bounded in bytes, where what a leak would keep is megabytes and
the bound is a fraction of one, so the machine's load cannot reach it. `exportRelease` holds a
20 s export's leftover array backing store under 0.25 MB; it measures 0.00 MB, and a render's
samples or decodes kept alive would be megabytes. A byte bound with a smaller margin than that
belongs in the profiler.

- **What it measures.** In the real preview build, opened the way the smoke opens it
  (`scripts/smoke.d/page.js`), with a source loaded through the facade: a churn of sources, each
  with a trim of its own and played, and of a trim on a source that stays; the counters and live
  objects by prototype before, after and settled; render load during real playback; frame cost;
  long tasks; the realtime factor of a plain render and of a render through four racks, the
  master's and lanes; and, on request, a CPU profile (`--cpu`) or a heap snapshot (`--heap`).
- **A count is read once it settles.** An audio node's wrapper is let go a block or two after the
  JS side drops it, so the settled column is read once two collections in a row agree, never
  straight after the churn. That holds for the smoke's `leaks` too, which polls collections rather
  than waiting on a clock.
- **A stale build is never measured.** dist/ is rebuilt when src/ is newer, as drive does (0013).
- **It remembers its own runs.** Every clean run is appended to `.profile-history.jsonl`, which is
  gitignored, and the next is read against the last ten at the same cycle count
  (`scripts/profile.d/trend.js`). A metric is called worse only when it is outside every recorded
  run, with the band's extremes trimmed once there are five, and past its tolerance from the
  median. The verdict is red only when a metric the code owns regressed (the render factors and
  the churn's wall clock), and yellow when only those that share the machine moved. `--accept WHY`
  starts a new baseline. `--cpu` and `--heap` runs are never recorded.
- **It blocks nothing.** It exits 0 whatever it finds. `.githooks/pre-push` runs it on every push
  and exits 0 on its last line. `BASE_NO_PROFILE=1` skips it.

## Alternatives considered

- **Thresholds on heap or time in the gate**: rejected; they fail with the machine's mood.
- **A committed history, or one on a shared runner**: rejected; numbers compared across machines
  measure the machines.
- **A golden profile with `--bless`**: rejected; a continuous number has no right value, only a
  recent one.
- **A pre-push hook that fails on a regression**: rejected; it gets bypassed, and a bypassed hook
  records nothing.
- **Waiting a fixed second for the graph to settle** (mulch): replaced by collecting until the
  counts agree, which waits exactly as long as the release takes.

## Consequences

A slow regression shows as a number against its own median, with the sha to bisect from. The
first three runs on a machine compare nothing. A push costs a few seconds of profiling unless
skipped.

## Amendments

- 2026-11-15: the release bound in bytes is written down as the one exception. `exportRelease`
  had asserted it since 5d while this record said no byte count was asserted. Kept rather than
  dropped, because it is the only check on a render's decodes outliving it, which no count of
  nodes sees, and its margin is an order of magnitude either side.

# 0007. Every action is a JSON command, `app` is the only writer, and the ring is the log

- **Date:** 2026-11-15
- **Status:** accepted; amended by `0011-blobs-are-the-bytes-imported.md` (blob loads)

## Context

A headless instrument is driven by a test, a script, an agent over `./scripts/drive` and,
later, a clone's screens. If any of them could write state directly, a session could reach a
shape no command describes, and nothing could replay it, undo it or say what happened. Mulch
settled this in its records 0009, 0014, 0060, 0063 and 0070.

## Decision

`src/app` is the only writer of `src/state`, and the only way in is a **command**: a member of
the union in `src/app/commands.ts`, JSON-serializable by construction, so a file of commands is
a test, a macro and a repro.

- **Scheduling is the envelope's, never the command's.** `{at?, cmd}`: `at` is seconds on the
  injected clock (`src/app/clock.ts`; `ctx.currentTime` live and offline, a number in a test),
  and absent means now. One queue (`src/app/queue.ts`) drains envelopes in `at` order, enqueue
  order within a tie, and refuses a non-finite `at` at the door. A command that throws costs
  itself, not the envelopes behind it.
- **The live queue pumps itself while anything waits.** The live instrument is built with a
  ticker (`intervalTicker(PUMP_MS)`, 10 ms): the queue starts it when an envelope is left
  pending and stops it when the queue drains, so an idle instrument runs no timer. A pending
  envelope is pumped every tick from the moment it is queued, so it is delivered within one tick of
  its `at`, as when the interval ran forever. A wall-clock timer armed for the next due time was
  rejected: `at` is on the audio clock, which stands still while the context is suspended. A
  render passes no ticker and pumps from each suspend (0014).
- **Every change is an event** on one bus (`src/app/bus.ts`), stamped there and nowhere else
  with a gapless `seq`, the clock's `at` (or the audio thread's own time for a fact it reported)
  and `wall`. A subscriber that throws costs the others nothing and becomes an `error` event.
- **The ring is the log.** The bus keeps the last 4096 events; what fell off is the first
  survivor's `seq`, never a row saying so. There is no durable full-session log.
- **Reads are separate channels**: `probe()` is the whole state as JSON, and `peek` is the
  per-frame read, which refills one scratch object and never clears or reallocates it.
- **A counter that can go unanswered is `number | null`**, never a zero that reads as measured
  (`heapMb` outside Chromium, `audioLoad` where the browser cannot say).
- **The transport commands, as built:**
  - `session.rewind` moves where `probe().at` is measured from and never the clock, which every
    envelope is stamped against.
  - `source.play` on a playing source restarts it from 0.
  - `source.load` takes a generated tone, or a stored blob that lands once it has been read and
    decoded (0011). With no storage attached, a blob is refused on the log.
- **Which commands enter history is declared once** (`COMMAND_HISTORY`, `src/app/wire.ts`),
  checked by the compiler against the union with `satisfies`.

## Alternatives considered

- **Direct store writes from callers**: rejected; the write would be on no log and in no history.
- **A `delay` or `time` field on commands**: rejected; scheduling would be decided in every
  reducer instead of one queue.
- **A durable full-session log**: rejected; it costs a store, a cap and a retention rule, and
  nothing reads it.
- **Zero for an unknown counter**: rejected; it cannot be told from a measured zero.

## Consequences

A replay is a file of envelopes against a clock, so a bug report and a test are the same thing.
Every new behavior is a new command variant and a class in `COMMAND_HISTORY`, and the compiler
refuses one left unclassed.

## Amendments

- 2026-11-15: step 4c wired the blob reader into `source.load` (0011).
- 2026-11-15: the live pump runs only while an envelope waits. It had been a 10 ms interval in
  `src/main.tsx` that ran forever. The owner decided it should do no work while nothing is
  pending, with no later delivery than before.

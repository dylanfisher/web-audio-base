# 0010. History is bounded session checkpoints restored through the graph, and a gesture is one entry

- **Date:** 2026-11-15
- **Status:** accepted

## Context

Every durable command is undoable (0007). Undoing each command by hand would need an inverse per
command, and every new command would need one too. A drag sends a stream of `param.set`, so an
entry per command would be a hundred entries for one movement. Mulch settled this in its records
0021, 0067, 0304, 0308 and 0405.

## Decision

`SessionHistory` (`src/app/history.ts`) keeps whole-session checkpoints, the durable projection
(0009), up to `HISTORY_CAP` (100) undo entries. Undo and redo restore a checkpoint; they never
reverse a command. History is in memory only: it is never stored, archived or hydrated. The blobs
its checkpoints name stay reachable against storage GC (`blobIds`).

- **Restored through the graph.** `engine.prepareRestore` builds a whole replacement graph beside
  the live one, decoding only what the cache does not hold (a `BlobReader` is asked on a miss
  only). `commit` swaps it in, and `discard` releases it. The master rack can't be prepared beside
  the live one, because there is one master bus. So it is rebuilt in place, and only when its
  durable projection differs (`restoreMaster`).
- **One restoration order** (`src/app/restore.ts`): the sources are added, then each stage runs
  across all of them (load, source values, rack instances, their values, their bypass, source
  lanes, rack lanes, source windows, rack windows, mute). Then come the master's rack and the
  active source. A window follows its lane because `automation.bounds` needs the lane to be held.
  The commands restate only what differs from a fresh source or instance: a bypass that is on, and
  a mute. `prepareRestore` builds the graph in the same order (`restoreVoice`).
- **A gesture is one entry.** `gestureOf` keys `param.set` and `automation.set` by (rack,
  instance, parameter), as JSON. A commit under the open key moves that entry's end. Another key,
  no key, `GESTURE_IDLE_MS` of quiet, or `gesture.end` closes the entry. A gesture that ends where
  it began leaves no entry.
- **Checkpointed once per gesture.** `record` is handed the call that takes the snapshot. A
  continuing commit holds that call, and the ledger spends it at the next boundary. The facade
  calls `settleFor` before it executes, because the held call reads the store. A checkpoint that
  `record` takes is never copied; what the constructor gets and what undo hands out are copied.
- **A group is one entry** (`history.group`). Its commands are checked before any of them runs.
  Its events are held until all of them have taken, and an error any of them would log fails the
  whole group. A failed group is rolled back to a snapshot taken before it, landed the way an undo is. The rollback graph is
  built only on that failure path. Commands sent after a group wait for it. A group about one value
  opens the gesture that the rest of the drag joins (`groupGesture`). The wire classes say which
  durable commands a group may hold (`group`) and which stand alone (`alone`).
- **A newer intent wins.** Every durable edit, group and restore bumps one counter. A restore
  whose graph was prepared before a later edit discards it, lands nowhere and says so on the log.
  A successful group bumps the counter too, but leaves loads in flight alone.
- **A restart is not a stop.** `commit(restarting)` tears down the voices of the sources the caller
  is about to play again, and they report nothing (0006). The facade carries each playing source
  whose sound the target leaves unchanged (`src/app/restorePositions.ts`): it seeks the new voice
  to the old playhead and plays it. A source whose sound changes, or that was paused, comes back
  stopped.
- **An instrument may record none.** `history: false` in `InstrumentOptions` takes no checkpoint
  for any edit or group. `history.undo` and `history.redo` are refused with an `error` event rather
  than ignored. A `history.group` and the commands that expand into one still run whole and roll
  back whole, because that is what the commands mean, not only how they are undone. A render's
  own instrument is built this way (0014).

## Alternatives considered

- **Inverse commands**: rejected. Every command would need one, and a missed one is a silent bug.
- **Stored history**: rejected. A reload is a new root, and a stored stack costs a store and a
  migration.
- **An entry per command**: rejected. A drag would fill the cap with one movement.
- **Rebuilding the master on every restore**: rejected. It would cut a master tail on an edit that
  had nothing to do with it.
- **Mulch's clip stages** (the instances kept, the cleared lanes): dropped along with clips.
  Restoration always starts from nothing.

## Consequences

A new durable field needs its stage in `restore.ts` and its step in `restoreVoice`, or an undo
loses it. History costs up to 100 sessions of memory. A blob stays stored while any checkpoint
names it.

## Amendments

- 2026-11-15: step 4b wired the ledger into the facade. Groups, the newer-intent rule and the
  carried playheads above were added then.
- 2026-11-15: an instrument can be built with no history. The owner decided offline renders record
  none: each command there cost a full-session stringify that nothing read.

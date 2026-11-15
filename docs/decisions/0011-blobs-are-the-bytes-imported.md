# 0011. Blobs are the bytes imported, stored apart from the session and decoded once

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A source plays audio a person imported. That audio has to survive a reload and an undo, without
the session growing by megabytes on every save. The decode has to happen once, however many
restores reach the same bytes. Mulch settled this in its records 0017, 0032, 0043 and 0047.

## Decision

`src/state/repository.ts` is one IndexedDB database, `web-audio-base`, with two stores:
`sessions`, which holds the one current session (0009), and `blobs`, which holds bytes keyed by
`BlobId`. A session names its blobs (`{blobId}`) and never holds them.

- **The bytes are the file's own.** `ingest` stores them unchanged: nothing is converted and no
  format is sniffed. A file whose name `src/lib/audioFile.ts` does not accept is refused before
  storage is touched. A file it accepts that will not decode is the load's error, and the source
  is left as it was. A file gets a fresh id with its name minted in (`importedBlobId`). An id
  that is already taken is refused, never overwritten.
- **Decoded once.** A blob load reads storage only when the engine's decode cache misses
  (`src/audio/decodeCache.ts`). Restores read through the same cache, so an undo over held audio
  reads nothing.
- **A load lands only if it is still wanted.** Each source has a load epoch. A later load, a
  remove, a restore or a failed group's rollback begins a new one. A group that succeeds does not,
  so it leaves other sources' loads alone. A decode that finishes for a stale epoch lands nowhere,
  with no error. A blob still loading counts in `stats().decoding`.
- **GC on every save.** One transaction puts the session and deletes every blob that neither the
  session nor history names (0010), except bytes this run ingested that no checkpoint names yet.
  Those are kept until one does, so an ingest survives an autosave before its `source.load`, and
  the next page load collects any that never were. A save that names a blob that isn't stored is refused whole.
  A save runs after every load in flight, so it never collects bytes a decode still owns.
- **Autosave** fires `AUTOSAVE_DELAY_MS` (500 ms) after the last store write. Only then is the
  session compared with what was last saved, so a burst saves once, a burst that nets to nothing
  saves nothing, and a transport write saves nothing. A group asks for one save when it ends.
  `session.save` saves at once and cancels the pending autosave. A save counts as done only once
  storage took it, so after a failed save the next burst saves again.
- **Hydration** happens at boot, behind `ready`. The stored session is validated and then built
  through the restoration order (`restorationCommands`, 0010), using the same reducers as a hand's
  edits. Stored data that does not validate is replaced with the fresh session and reported with
  `session.discarded` (0009). A replayed command that fails is reported on the log, and the
  rest still run: the owner's choice, "Log it, restore the rest". A store that cannot be read at
  all is reported on the log too, and `ready` still settles; the instrument then runs on a fresh
  session that autosaves nothing until the next boot reads the store, so it cannot overwrite what
  is stored. `session.save` still saves by hand. Hydration leaves nothing to undo. A command sent before `ready` waits for it.
- **The database opens beside the worklets** in boot (`src/app/boot.ts`), and a failure of either
  fails the boot.

## Alternatives considered

- **Bytes inside the session**: rejected. Every save would rewrite megabytes, and history would
  hold a copy of every one.
- **Transcoding on import**: rejected. The decoder already reads every accepted format, and a
  re-encode is a second copy that is worse than the first.
- **Deleting a blob when its source lets go of it**: rejected. An undo could no longer reach it.
  GC by reachability is the one rule.
- **Hydration through a prepared graph**: rejected for boot. There is no live graph to keep
  playing, and building through the commands means a restored session is one the reducers could
  have made.
- **Mulch's `restoreInto`**: not ported. All it added to the commands was the spent-id seed, and
  that list is gone (0008). Hydration replays `restorationCommands` directly.

## Consequences

Storage holds the bytes of every source that is or was undoable in this run, and nothing more
after the next save. A blob that is missing at boot leaves its source unloaded, with an error on
the log. The next save then records the source with no sound, and the reference is lost. A
second tab writes the same database; nothing here coordinates two tabs.

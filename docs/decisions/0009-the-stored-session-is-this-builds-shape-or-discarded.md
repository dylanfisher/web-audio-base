# 0009. The stored session is this build's shape, or it is discarded

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A session is written to storage, read back on the next load, carried in an archive and held in
history. Before the first production release the shape changes often, and a migration per change
is code nobody will read twice, guarding data nobody else has. Mulch settled this in its records
0017, 0026 and 0043.

## Decision

The durable session (`src/state/session.ts`) has exactly one shape: one `Session` type, one
projection from the live store (`sessionSnapshot`), and one validator (`validateSession`). There
is no version field and no migration. Stored data that does not validate is discarded and the
instrument starts fresh.

- **The projection is the shape.** It rebuilds every field in declared order and leaves out what
  only the live store holds (a source's duration, `playing`, `paused`), so one session has
  exactly one JSON, and the validator takes a projection back unchanged.
- **The validator is strict.** Every record is held to its exact keys (`exactKeys`); every value
  to its parameter's declared range; every lane to its normalized form; every rack entry to a
  registered effect with exactly the parameters it declares; and every lane window (`laneBounds`,
  kept beside the lane, as in mulch) to an increasing range on a parameter that holds a lane.
- **A source's mute is durable**: `muted` is stored, undone and restored like any value, as the
  owner chose ("Saved, undoable"), so a restore puts a muted source back muted.
- **Blobs are named, not held.** A source records `{blobId}` or a generated tone; the bytes live
  apart from the session, and `sessionBlobIds` is the one walk that says which blobs a session
  still needs.

## Alternatives considered

- **A version field and migrations**: rejected while pre-release; it is an append-only pipeline
  for data nobody else has. It returns at the first production release.
- **Repairing what can be repaired** (dropping an unknown field, clamping a value): rejected; a
  repaired session is a shape no build wrote, and the repair hides the change that broke it.
- **A permissive validator that ignores extra keys**: rejected; a session from another build
  would load as this one.

## Consequences

Changing the shape is one edit to the type, the projection and the validator, and every stored
session from before the change is discarded. The pre-release line in AGENTS.md and this record
expire together: the first production release needs versions and migrations.

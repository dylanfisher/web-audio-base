# 0008. A source id is opaque, durable and caller-supplied, and the session's list is the only registry

- **Date:** 2026-11-15
- **Status:** accepted

## Context

Every command that touches a source names it, and a file of commands has to be able to add a
source and then address it. If the reducer minted ids, a replayed file would get different ids
from the ones it was written against; if ids were list indexes, a remove would change what every
later index means. Mulch settled this in its records 0019 and 0029, and then, in 0082, added a
list of every id a session had ever drawn so a letter shown to a person was never handed out
again.

## Decision

A `SourceId` (`src/state/store.ts`) is an opaque string the caller supplies with `source.add`,
checked only as durable text. The session's own `sourceList`, of `{id, name}` entries, is the one
record of which sources exist and in what order; `sources` is keyed by it and validated against
it as one shape.

- **A session may hold no sources.** A fresh session holds none, and `activeSource` is null
  exactly when the list is empty. Adding the first source activates it; removing the active one
  activates the source that takes its slot, or nothing.
- **The name is decoration, not identity**: durable text a hand sets, which two sources may share.
- **No spent-id list.** Mulch's 0082 is not carried over: this build mints no ids and shows
  none to a person, so whether an id may come back after a remove is the caller's business. An
  id given back names a new, empty source.
- **The master is `RackId = null`**, never a reserved id, because any literal is one a caller
  could pick (0004).

## Alternatives considered

- **Ids minted by the reducer**: rejected; replay and restore would not reproduce them.
- **List indexes as identity**: rejected; an index is a fact about the list when a command was
  written, and a remove changes it.
- **A compile-time tuple of sources**: rejected; a clone decides how many sources it has.
- **Mulch's spent-id list (0082)**: rejected; it guards a letter shown to a person, and nothing
  here draws or shows one. A clone that mints ids for people to see adds it back.
- **A floor of one source**: rejected; a session with nothing loaded is a real state.

## Consequences

A JSONL file can add a source and address it by the id it wrote, and the same file replayed
makes the same session. Membership is a question only a session can answer, so every reader asks
the list (`sourceIn` throws on an id nobody added).

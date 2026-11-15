# 0012. The portable session is a strict native container

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A session has to leave one browser and arrive in another with its audio: as a file a person
keeps, as an attachment to a bug report, or as a fixture. Its blobs live apart from it (0011), so
a file needs to carry both, and an import must not half-replace a live session. Mulch settled
this in its record 0020.

## Decision

`src/lib/sessionArchive.ts` is a binary container. It has the magic `web-audio-base\0`, an entry
count, and then entries, each with a name, a length and a CRC-32 (`src/lib/crc32.ts`). The first
entry is `manifest.json`, the session. Each blob that a source of the manifest names follows it,
under `blobs/` plus the hex of the id's UTF-16 code units, sorted by id. The same session always
makes the same bytes.

- **Strict both ways.** Making an archive refuses bytes the manifest does not name, and a blob it
  names that is missing. Parsing refuses a foreign magic, a truncation, trailing bytes, a bad
  checksum, a duplicate, missing or unknown entry, and an impossible entry count. It refuses all of
  these before it hands back anything.
- **No container version.** Before the first production release, stored data has one shape
  (0009). An archive from another build fails `validateSession` and is refused.
- **Staged, then imported.** `ingestSession(file)` parses the file, validates the session and
  checks that the blobs are exactly the ones it names. It then stages the pair and answers
  `{archiveId}`, a handle that is JSON. `session.import` names that handle and nothing else: a
  handle carrying any other field is refused. The import prepares the graph beside the live one
  (0010), then replaces storage in one transaction (`repository.replace`), then swaps the graph
  and the store, and re-roots history. A failure before the swap leaves the live session, its
  graph and its storage as they were. A later intent overtakes an import, which then lands nowhere
  and says so on the log. Bytes this run ingested that no session names yet survive the
  replacement (0011). An import waits for hydration and for every load in flight.
- **`session.import` stands alone** in history (`alone`, `src/app/wire.ts`). It is not an entry
  and cannot sit inside a group.
- **`exportSession(name)`** writes the session and exactly the bytes it names, after hydration
  and every load in flight. The name is the caller's to choose.
- **No file extension is decided.** The owner chose "Leave undecided": each clone picks its own
  when it adds a picker.

## Alternatives considered

- **ZIP**: rejected. It brings a dependency or a hand-written codec with far more surface than one
  manifest and its blobs need.
- **The bytes inside the JSON** (base64): rejected. It is a third larger and needs a second parse.
- **Importing straight from a file in the command**: rejected. A command is JSON, and a file is
  not.
- **A version byte**: dropped while pre-release, as 0009 does for the session.

## Consequences

An archive is only as portable as the build that reads it: one made before a shape change is
refused after it. Staged archives stay in memory until they are imported or the page closes.

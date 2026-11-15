# 0015. An export is a take of the whole session, warmed to its settle point, with its rate measured

- **Date:** 2026-11-15
- **Status:** accepted

## Context

Exporting audio is the one way a session leaves as sound. The take has to be what the session
sounds like at a moment someone chose, rendered by the one render (0014) rather than a second
path. It shouldn't cost a replay of an hour-long performance when a second of it would put the
instrument in the same state. Mulch settled this in its records 0077, 0216, 0227, 0239 and 0315.

## Decision

`exportAudio(instrument, spec)` (`src/app/exportAudio.ts`) takes the instrument's `snapshot()`,
turns the session into `restorationCommands` plus a `source.play` for every source that holds
something, and hands them to `renderOffline` with the snapshot's bytes. It answers a `.wav` File,
its fingerprint, the commands, the take it rendered and the rate it rendered at.

- **The whole session plays.** The plays are the export's own intent, not a reading of the
  transport: a session stopped before exporting still exports sound. A source holding nothing is
  not started, because that play would be refused.
- **A take begins where the ear is.** `ExportSpec` says how far behind the live performance
  (`probe().at`) the take begins (`backSecs`: nought is now, a positive number is that long ago, a
  negative one is past the ear) or that it begins at the top (`fromStart`). Everything before the
  take is rendered as a warm-up and dropped (`fromSecs`).
- **The warm-up is bounded by what the session remembers.** `sessionSettleSecs` is the longest
  `settle` of every wired-in instance, on the sources and the master, through `effectSettleSecs`
  (`src/audio/params.ts`), and never less than `SETTLE_FLOOR_SECS`. A lane anywhere makes it
  infinite, because where a take falls in a lane's cycle depends on how long it has run. The
  settle shortens a take begun at the ear or past it, and never one a lookback placed, because the
  only way to reach a window already heard is to render up to it.
- **One cap for both halves.** `EXPORT_MAX_SECS` (an hour) bounds the warm-up and the take
  together, because an offline context allocates its whole length up front. A take that would pass
  it begins earlier and says it was `clamped`.
- **Refused before rendering:** a length outside the cap, a `backSecs` that is not a number within
  it, a `fromStart` that is not a boolean. A command the render refused fails the export rather
  than leaving a source silently out of the file.
- **The rate is measured, never shipped.** Every render reports its own clock against the wall
  clock at each stop it already makes, and the export answers the rate that came out, or null.
- **The name.** `window.base.exportName()` offers the local day, `web-audio-base-export` with the
  local minute, and what the active source is made of (its generator, or the stem of the file it
  was imported as), each one word (`src/lib/exportName.ts`). A typed name is cleaned rather than
  refused, cut to 96 bytes between characters, and falls back to the default when it cleans to
  nothing or to a name Windows reserves.
- **Proved against the render.** The smoke exports a stopped session holding an imported and a
  generated source, renders the same commands directly, and holds the two to -48 dBFS peak and
  -80 dBFS RMS apart (mulch 0099). It also checks the fade, the warm-up, and what the export lets
  go of afterwards.

## Alternatives considered

- **Exporting only what is playing**: rejected; a performer who stopped to export would get
  silence.
- **Replaying the whole performance before every take**: rejected for a take at the ear; past the
  longest memory it renders the same instrument at a cost of minutes.
- **A fixed or remembered render rate for estimates**: rejected; a rate is a fact about the
  machine, so it is measured each time and never stored.
- **Mulch's yard name in the offered name, its dialog length helpers and the session archive
  beside the take**: not ported. A source's name is decoration (0008) and the plan drops it from
  the name. No screens ship. And 0012 leaves the archive's extension to each clone, which
  `exportSession(name)` already serves.

## Consequences

A clone's export is one call, and a new effect's `settle` is all the warm-up needs to know about
it. A session holding any lane warms its whole performance, up to the cap. A clone that adds a
dialog adds its own length fields and its own estimate from `rate`.

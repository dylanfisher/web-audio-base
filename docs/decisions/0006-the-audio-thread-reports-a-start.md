# 0006. The audio thread alone reports a start, and a restart is not a stop

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A source is scheduled a lookahead ahead of the clock, so when it really starts sounding is
something only the audio thread knows. A main-thread timer guessing at it is late by however busy
the page was, and offline no timer fires at all. A seek on a playing source has to move the
playhead without the session flickering through a stop. Mulch settled this in its records 0011,
0032, 0052 and 0088.

## Decision

A source's voice (`createSourceVoice`, `src/audio/source.ts`) posts each plan
(`{id, startTime, offset, endsAt}`) to one worklet, `source-reporter`, which reports `started` at
the plan's start and `ended` at the instant its buffer runs out, each once and stamped with the
plan's own time, never the block's. The voice turns those into `SourceReport.started` and
`stopped("ended")`; no main-thread timer or source `ended` event reports either. The events
keep those stamps: `source.started` and an ended `source.stopped` are stamped with the reporter's
time, and a stop a command made is stamped when the command ran.

- **Reports carry the plan id**, and the voice drops one for a plan it no longer holds: the audio
  clock runs ahead of the main thread, so a report can be in flight across a halt.
- **A restart is not a stop.** A play over a playing source, or a seek while playing, tears the
  plan down and starts another with no `stopped` between; the new plan's `started` follows. Every
  `started` is followed by exactly one `stopped` before the source is next quiet, including a stop
  inside a restart's lookahead. A play stopped inside its first lookahead never sounded and
  reports nothing.
- **`StopReason` is `ended`, `command` or `paused`.** A pause holds the playhead (inside the
  lookahead, where the play would have started) and the next play resumes from it; a stop, a load
  and a dispose forget it.
- **A worklet is a precondition of the context, not of the chain.** Whoever creates a context
  awaits `loadWorklets` over the one `MODULES` list before building on it, so the chain stays
  synchronous and a missing processor throws at construction. `src/audio/worklet.test.ts` checks
  every processor's registered name against `worklet.ts`.
- **One decode cache per audio host**, keyed by blob id (`src/audio/decodeCache.ts`): one decode in
  flight at a time, eight results held, least recently used evicted. A refused decode names the
  blob, its size and, for an MP4, its codec.
- **An offline render drains the reports** with `syncReports`: a token through the port that comes
  back once every earlier plan and report has crossed.

## Alternatives considered

- **Reporting a start from the main thread at `startTime`**: rejected; it is a guess, and offline
  it never fires.
- **Reporting the end from the source's `ended` event**: rejected; it is a second channel beside
  the port the render drains, so a render could not tell when it had heard everything.
- **Reporting a stop and a start for a seek**: rejected; every reader would see the source stop
  and restart for a gesture that never went quiet.
- **Loading worklets lazily from the chain**: rejected; the chain would become asynchronous, and
  a processor that failed to load would be skipped and render an export missing it.

## Consequences

Because starts and stops pair, the tier above can write a source's "playing" from the reports
alone: true on `started`, false on `stopped`. A host that creates a context loads the worklets
first and connects each voice's reporter node so the audio thread pulls it.

## Amendments

- 2026-11-15: an ended `source.stopped` carries the reporter's stamp. It had been stamped by the
  main thread when the report arrived, unlike the `started` it pairs with.

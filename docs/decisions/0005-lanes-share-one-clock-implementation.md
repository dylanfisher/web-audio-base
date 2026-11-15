# 0005. Automation lanes share one clock implementation, freeze at their holder's halt and are armed by the offline pump

- **Date:** 2026-11-15
- **Status:** accepted

## Context

An automation lane is a recorded gesture that repeats. It has to be sample-accurate, live and
offline alike, keep its phase when the transport stops and starts, and survive a render longer
than any one scheduling window. Mulch settled this in its records 0022, 0024, 0035, 0040, 0071 and
0079, and wrote the arming walk twice, once for a deck and once for the master rack.

## Decision

`createLanes` (`src/audio/lanes.ts`) is the one lane clock and arming walk; every source holds one
and the master rack holds one.

- **A lane is its own loop.** A point is `{at, value}`, `at` in seconds from the start of its
  gesture, and the lane repeats on `laneSpan`, its last point's time, from the anchor it was
  recorded at. It is scheduled sample-accurately onto the bound AudioParam
  (`scheduleAutomation`), never from a frame loop, and is keyed by (instance, parameter).
- **The clock runs only while the transport sounds.** A source's halt (`hold`, then `reset` to the
  manual values) freezes its lanes where they stand; the next play (`release`) moves every anchor
  forward by exactly the gap, so a lane picks up mid-cycle. Nothing plays the master, so its lanes
  ride the context clock and never halt. Every reader (arming, `peek`) reads the one
  frozen-or-running clock, so what is painted matches what is scheduled.
- **Arming lays a horizon ahead.** Every cycle beginning within `AUTOMATION_HORIZON_SECS` (8s) is
  scheduled at once, at most `MAX_AUTOMATION_CYCLES` per arming, and re-armed every
  `AUTOMATION_REARM_SECS` (half the horizon). Live, that is an interval. No timer fires while an
  `OfflineAudioContext` renders, so **the offline host pumps instead**: it suspends at the same
  cadence and calls the same arming (`armAutomation`). There is no offline scheduling path.
- **The same gesture arriving again keeps its phase.** A lane whose values match the held one in
  order (a re-base or a stretch) keeps its anchor; different values are a new recording. An
  emptied lane hands the parameter back to its manual value at once.
- **A lane belongs to its instance**, and goes when the instance is removed.

## Alternatives considered

- **Arming per transport pass**: rejected; a lane would restart with every play and drift against
  nothing, instead of running on its own length.
- **Lanes on the audio clock for sources too**: rejected; a paused source's automation would drift
  with wall time and come back somewhere else.
- **A second, offline scheduler**: rejected; it is a second signal path (0004).
- **Two arming walks, one per holder**: rejected; they are the same walk over different clocks.
- **One session-wide clock for every source**: rejected; a stopped source's lanes would move
  while it is silent.

## Consequences

A render longer than one horizon keeps its lanes moving because the pump arms them. `MIN_LANE_SPAN`
has to stay at or above `AUTOMATION_REARM_SECS / MAX_AUTOMATION_CYCLES`, or a short lane stutters
once a tick; `src/audio/lanes.test.ts` holds it.

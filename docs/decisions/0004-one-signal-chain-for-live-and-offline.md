# 0004. One signal chain for live and offline

- **Date:** 2026-11-15
- **Status:** accepted

## Context

An export has to sound like what was heard. If the offline render built its graph through
different code from the live one, every difference between the two (a missing limiter, an
effect wired in another order) would be a file that does not match the performance, and nothing
would say so. Mulch settled this in its records 0011, 0320, 0321 and 0386.

## Decision

Live playback and offline render build one graph, through the same constructors, written against
`BaseAudioContext`:

- **A source's chain** (`buildSourceChain`, `src/audio/chain.ts`) is its rack, then the fader
  (`source.gain`), then the mute, then the destination. Effects are pre-fader. The meter is a
  dead-end analyser tapped off the fader, above the mute, so a muted source still reads its own
  level: a mute is silence out and a moving meter, which is what tells it from a stop. The mute
  is a gain of its own, never a second writer on `source.gain`, and it ramps.
- **The master bus** (`createMasterBus`, `src/audio/context.ts`) is the master rack, then the
  sum, then a limiter, then a tanh soft clip at 0.98. Its meter taps the sum, before the limiter,
  because a meter after the ceiling could never say the output was too hot. `MasterPeek` is each
  channel's peak and the louder channel's power.
- **The master rack is addressed as `RackId = null`.** It holds instances only, no parameter of
  its own, and is built inside `createMasterBus`, so a render gets it from the one call both
  hosts make.
- **`scripts/arch` names each constructor's allowed callers** (`GRAPH_CALLERS`):
  `createEffectRack` from `src/audio/effects/rack.ts`, `src/audio/chain.ts` and
  `src/audio/context.ts`; `buildSourceChain` from `src/audio/chain.ts`; `createMasterBus` from
  `src/audio/context.ts`. Each list names the defining file because the rule matches the
  definition too. A step that adds a production caller adds it to the list. Tests may call them
  directly.
- **The live context is `createLiveContext`** (`new AudioContext({ latencyHint: "interactive" })`,
  as in mulch), which lands in `src/audio/context.ts` with its first reader in 3d. The engine
  calls it and never constructs an `AudioContext` itself.

## Alternatives considered

- **An export-only graph**: rejected; it is the second signal path this record exists to refuse.
- **The master as a source with no audio**: rejected; every source would then be checked for
  whether it has a buffer, and the master would sit in the source list a hand made.
- **Muting through `source.gain`**: rejected; unmuting would have to remember the level, and the
  meter would go quiet with the sound.
- **Metering after the soft clip**: rejected; it can never read above the ceiling.

## Consequences

A render is the instrument on another context, so its fingerprint measures what was played. A new
host (render, export) builds through the same constructors and needs a `GRAPH_CALLERS` entry,
which is the moment a reviewer asks whether it is a second chain.

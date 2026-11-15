# 0002. An effect is a registry entry

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A rack chains effects onto a source or the master, and a clone will add effects of its own. If
an effect's parts (its parameters, its graph, how a lane reaches it) were spread across the chain,
the parameter list and the session, every new effect would reopen shared code. Mulch settled this
in its records 0011, 0016, 0049 and 0239.

## Decision

An effect is one plugin file in `src/audio/effects/` and one entry in `EFFECTS`
(`src/audio/effects/registry.ts`). The plugin owns its id, label, parameter declarations, graph
construction, parameter bindings, disposal, and `settle`: how many seconds its output goes on
depending on what it was fed. The registry derives the id unions from that list and validates it
at load.

- **One parameter is one AudioParam.** `automationTarget(param)` answers a single `AudioParam`,
  and a parameter that drives several nodes derives them from one param inside its own graph
  rather than widening the contract.
- **Every entry declares `settle`, and none is defaulted.** An effect that remembers nothing and
  one nobody thought about look the same from outside, and the second would shorten an export's
  warm-up. One with no state returns `SETTLE_FLOOR_SECS`; `Infinity` is a real answer. The
  registry refuses one that is not a usable number.
- **Rules that need one declaration are checked in `defineEffect`** (a choice list names every
  step and takes no lane), so the throw names the plugin file. Rules across entries (unique
  effect and parameter ids, no parameter that both rebuilds and takes a lane) are
  `validateEffects`'.
- **One reference effect ships:** `trim`, a single GainNode with `trim.gain` 0 to 2, default 1,
  and a linear lane. It proves the rack end to end; clones add their own.

## Alternatives considered

- **Hand-wiring an effect into the chain**: rejected; each one reopens the chain and the
  parameter list, and nothing checks that live and offline wire it the same way.
- **A contract that takes several AudioParams per parameter**: rejected; every plugin and the
  lane scheduler would grow for the sake of one effect that can derive its nodes itself.
- **A default `settle`**: rejected for the reason above.
- **Mulch's presentation fields (icon, width, face, drift, look, presence)**: dropped with its
  screens and picture. A clone that draws effects declares what it needs on the entry, not in a
  map from ids to pictures beside it.

## Consequences

Adding an effect is one file and one line, and the id unions, defaults and lookups follow. The
registry validates at module load, so a bad entry fails the first test that imports it.

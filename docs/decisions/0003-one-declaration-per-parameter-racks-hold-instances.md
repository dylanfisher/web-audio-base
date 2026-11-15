# 0003. One declaration per parameter, one value per (instance, parameter), and racks hold instances

- **Date:** 2026-11-15
- **Status:** accepted

## Context

A source has parameters of its own and a rack of effects, and a rack may hold the same effect
twice. Defaults, automation, the session's stored values and the graph's bindings all need to
agree on what a parameter is, and a value has to land on the right one of two identical
instances. Mulch settled this in its records 0023, 0030, 0065, 0090, 0102 and 0104, and learned
0203's lesson about import cycles the hard way.

## Decision

`src/audio/params.ts` composes the source's own declarations (`source.gain`, 0 to 1.5, default
1, with a lane) with every registry entry's into `PARAMS`, the one declaration lookup. Defaults,
lane ids and ownership are derived from it, and it throws at load on a duplicate id or two lanes
sharing a label. A rack (`src/audio/effects/rack.ts`) holds **instances**, each under an opaque,
caller-supplied id, so a value is addressed by (instance, parameter): `paramKey` is that pair as
JSON, and `paramReachable` is the one statement of which pairs a rack can reach.

- **Every rack operation rewires or restores.** Add, bypass, remove and reorder rewire the graph
  and either take or throw; a refused rewire puts the rack back as it was and disposes nothing it
  still holds. Callers write the session only after the rewire took.
- **Bypass drops edges only.** A bypassed instance keeps its nodes and bindings, so a move made
  while it is off is the value it comes back at, and a lane keeps a target.
- **Reorder takes a permutation** of the held instances and nothing else.
- **A rebuild is owed to the gesture end.** A parameter declared `rebuild` is built on the first
  move of a run on one (instance, parameter) and again at `endGesture`, not in between. A move
  that continues nothing is built where it arrives, so a restore or a command off the wire is
  never left waiting for a hand. A `rebuild` parameter takes no lane.
- **A live move is joined over its own cadence** (`src/audio/ramp.ts`): a move inside
  `SAME_GESTURE_GAP_SECS` of the last ramps over exactly that gap, however short, so a drag has
  no flat steps. A hold is pinned by hand, never with `cancelAndHoldAtTime` at a past time, which
  Chrome answers with 0; only a lane cycle whose origin is still ahead uses that method.
- **The rack imports params and the registry as types only.** `params.ts` reads the registry at
  module scope, so a value import back would close a loop that throws in the temporal dead zone
  at load. `add` takes the plugin object, which the caller has already looked up.

- **A copy and a move are built through restoration.** `effect.duplicate` makes a new instance
  under the caller's id, right after the original, holding everything the original holds.
  `effect.move` carries an instance, id and all, to another rack at an index. A move inside one
  rack is refused, because that is `effect.reorder`. `source.duplicate` copies a whole source. The
  copy's rack keeps the original's instance ids, because an id is unique only inside its own rack.
  Each of the three is one history entry, replayed through the restoration order (0010).

## Alternatives considered

- **Keying a value by parameter alone**: rejected; two instances of one effect would share it.
- **A separator-joined key**: rejected; an instance id is opaque, so no character is free to
  join on. JSON reserves none.
- **Disposing a bypassed instance**: rejected; unbypassing would rebuild it and lose its values.
- **Building a rebuild on every move, or only at the gesture end**: rejected; the first is the
  cost the flag exists to refuse, the second leaves values from a restore or the wire unbuilt.
- **Mulch's seeded defaults**: dropped; `effectParamDefaults` is the declared defaults.

## Consequences

A new effect's parameters reach defaults, lanes and lookups by being declared. `src/app` checks
`paramReachable` before writing a value or scheduling a lane, and sends `endGesture` when a hand
lets go (phase 3).

## Amendments

- 2026-11-15: step 4e added copying and moving instances, and copying a source.

# 0001. Mulch's stack, and its foundation ported without its instrument

- **Date:** 2026-11-15
- **Status:** accepted

## Context

web-audio-base is a template cloned and extended per audio project. Its foundation comes from
mulch (`~/projects/mulch`, records in its `docs/decisions/`), a browser loop instrument whose
core held up well: one signal chain shared by live playback and offline export, every action a
JSON command that is logged and replayable, stored undo/redo history, deterministic export, and
an effects registry whose racks chain onto any source or the master. Mulch also carries a great
deal that belongs to it alone.

## Decision

Use mulch's stack at the latest versions available on 2026-11-15: TypeScript 7 (native
compiler, strict) on Node 26.13.1, pnpm 12, Vite 8, React 19, Tailwind 4, shadcn (base-lyra) on
Base UI, Zustand, oxlint + oxfmt, Vitest 5, Playwright. The same tiers
(`lib → audio → state → app → ui`, plus `workers`), enforced by `scripts/arch` reading
docs/map.md.

**Ported from mulch:** the signal chain and master bus, the parameter registry, the command
union and its JSON envelope, the event log, history and its stored undo/redo, the session shape
and its validation, IndexedDB persistence, offline render and deterministic WAV export, the
effect registry, racks and instances, and the harness (`map`, `arch`, `lint`, `drive`, `smoke`,
`measure`, `profile`, `bench`). Its decisions come over as distilled records numbered from 0002,
each citing its mulch number.

**Generalized:** a mulch deck becomes a plain _source_: an opaque, durable id in the session's
source list, with a buffer, gain and its own rack. A session holds any number, including none.

**Left behind:** decks as such, loops, the mulcher, the visualizer and every drawn picture,
mulch's effects themselves (one trivial reference effect ships instead, to prove the rack), and
any UI screens: the base is headless, with the frontend stack installed and no components.

## Alternatives considered

- **A published library package instead of a template**: rejected; each project is expected to
  change the foundation itself, not configure it from outside.
- **Shipping a minimal UI shell**: rejected by the owner; clones build their own screens.
- **One source plus the master, or the master only**: rejected; every clone would rebuild the
  source registry mulch already had.
- **Copying mulch's ~400 decision records verbatim**: rejected; they describe decks, loops and
  pictures throughout and would mislead.

## Consequences

Fixes can move between mulch and its clones, since they share a stack. Packages installed ahead
of their first import are listed in `knip.jsonc` until something imports them.

## Amendments

- 2026-11-15: `components.json` aliases shadcn's hooks to `@/ui/components/hooks`, inside the
  `ui/components` tier. They had pointed at `@/ui/hooks`, which a generated component may not
  import, so the first `shadcn add` that brought a hook would have failed `scripts/arch`. The
  owner decided they are generic generated primitives, so they live with the components.

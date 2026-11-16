# Code map

Where things live, and how to find one before you build a second. Read this before creating any
new file.

This file describes **shape, not contents**: conventions and search commands, never an inventory.
An inventory would be a second copy of facts the code already holds, and nothing would fail when
it went stale. The grep is the list.

## Find before you create

AGENTS.md principles 1–3 (single source of truth, match the surrounding code, DRY on the third
occurrence) all depend on this. None of them can be followed against code you haven't searched.

| Before adding…                    | Run                                                  |
| --------------------------------- | ---------------------------------------------------- |
| anything at all                   | `./scripts/map`: every file in `src/`, one line each |
| any named thing                   | `rg -i '<name>' --type ts`                           |
| a UI primitive                    | `ls src/ui/components/`                              |
| a helper / util                   | `rg 'export (function\|const)' src/lib/`             |
| an audio parameter                | `rg '<name>' src/audio/`                             |
| an effect                         | `ls src/audio/effects/`                              |
| a command or event                | `rg '"<area>\.' src/app/`                            |
| a type / interface                | `rg '(type\|interface) <Name>' --type ts`            |
| a change to how something behaves | `rg -il '<topic>' docs/decisions/`, then read it     |

If a search turns up something close but not identical, that's the second occurrence. Use it or
duplicate it; do not abstract yet (principle 3).

## Roles

Every file under `src/` says what it is, in one line, at the top of itself:

```ts
/**
 * @role The one per-source signal chain, shared by the live context and offline render.
 * @instead A parameter's range or default → src/audio/params.ts.
 */
```

- **`@role` is required**: one per file, present tense, what the file _is_. `./scripts/map`
  assembles them into the catalogue, and the gate fails on a file without one.
- **`@instead` is optional** and points at the thing someone would otherwise duplicate. Write one
  the day a near-duplicate is proposed, not before. Any `src/…` path it names must exist.
- `src/ui/components` is exempt: it is regenerated, so a line written there is lost on the next
  `shadcn add`. Those files are indexed by their exports.

## Reuse, variant, or new

Work top to bottom; stop at the first match.

```
1. A colour, radius, or type stack?     -> src/ui/tokens.css. Never a literal, never an arbitrary
                                           Tailwind value.
1b. Styling a piece of text?            -> one `type-*` utility and nothing else. See Naming.
2. An audio parameter?                  -> declared once in the parameter registry under
                                           src/audio/; defaults, automation and serialization
                                           derive from it.
3. An effect?                           -> a new file in src/audio/effects/, registered in the
                                           registry. Never hand-wire one into the chain.
4. A user action?                       -> a command in src/app/: a JSON-serializable variant of
                                           the command union, executed and logged like every other.
5. Maths with no state and no context?  -> src/lib. It is the tested layer; keep it reachable.
6. A generic control?                   -> pnpm dlx shadcn@latest add <name>, into
                                           src/ui/components. Never hand-author one.
7. A new visual variant of one?         -> its cva map. Not a wrapper, not a one-off className.
8. Project knowledge, store reads, or the audio graph in a component? -> src/ui.
```

## Tiers

| Tier              | Path                | What belongs here                                                                                                                                                                                       | May import from                       |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **lib**           | `src/lib`           | Pure helpers: DSP maths, WAV encoding, time↔sample conversion, records. No state, no `AudioContext`, no DOM. The well-tested layer.                                                                     | nothing in this table                 |
| **audio**         | `src/audio`         | The Web Audio graph: the parameter registry, the effect registry and racks, worklets, the source chain and master bus. Written against `BaseAudioContext` so live and offline share one implementation. | lib                                   |
| **workers**       | `src/workers`       | Worker entrypoints, such as WAV encoding. Message-passing only.                                                                                                                                         | lib                                   |
| **state**         | `src/state`         | The session store, selectors, IndexedDB persistence, and the one durable session shape.                                                                                                                 | lib, audio                            |
| **app**           | `src/app`           | The headless engine: commands in, events out. The command union, the event bus, history, the facade, and the offline render host. The **only writer** of `state`.                                       | lib, audio, workers, state            |
| **ui/components** | `src/ui/components` | Generic UI primitives: shadcn / Base UI output. No project knowledge, no store reads.                                                                                                                   | lib                                   |
| **ui**            | `src/ui`            | A clone's own components, and `tokens.css`. Subscribe to store slices; never own session state.                                                                                                         | lib, audio, state, app, ui/components |

**Dependency direction is one-way: ui → app → state → audio → lib.** Never upward, never
sideways. `src/ui` may also import `src/state` directly, for **reads only**; every write goes
through `app`. `src/main.tsx` is the entry point and belongs to no tier.

`src/ui/components` is generated: `pnpm dlx shadcn@latest add <name>`, then `pnpm format:write`.
The style, which decides both the look and the underlying library, is `components.json`.
A hook that `shadcn add` brings with a component lands in `src/ui/components/hooks`, inside the
tier, because the components that import it may import only lib. A clone's own hooks go in `src/ui`.

Enforced by [`scripts/arch`](../scripts/arch), which **parses the table above**: the rows are the
rule. Edit a row and the enforced rule moves with it.

## Naming

- One thing per file; the filename is the thing's name.
- Directory names plural, file names singular: `src/ui/components/button.tsx`.
- Tests sit beside what they test, `*.test.ts`. When one file is tested alone, the name is the
  file's (`cn.ts` → `cn.test.ts`); when a seam of several files is tested together, the name is the
  behavior's (`history.test.ts`). **`ls` the directory before adding a test file**: the test for
  what you changed may already exist under the behavior's name. Never a `__tests__` tree.
- Components are `PascalCase.tsx` and export a named function; everything else is `camelCase.ts`.
- **Soft cap 400 lines per file, hard cap 800.** Past 400 the fix is usually a missing
  abstraction. The soft cap is `oxlint`'s to report, waived in the file with a reason; the hard
  cap is checked by `scripts/arch`, where no waiver reaches. Both numbers are read from this
  sentence.
- Imports of our own code use the `@/` alias. Relative only within the same directory.
- **Type is one `type-*` utility, never loose classes.** A call site names a variation
  (`type-display`, `type-title`, `type-body`, `type-eyebrow`, `type-readout`, all in
  `src/ui/tokens.css`) and adds no `text-*` size, `font-*`, `leading-*` or `tracking-*` of its
  own. Colour and layout classes sit beside it. `src/ui/components/` is exempt. A new variation is
  a new `@utility` in `tokens.css`.

## Promotion

Things move up a tier deliberately, never by accident:

- **Third occurrence** → extract to the lowest tier all three callers can reach (principle 3).
- **A `src/ui` component loses its project knowledge** → it belongs in `src/ui/components`.
- **A primitive grows a store read or a domain type** → it was never a primitive; move it up.
- **A helper in `src/audio` stops touching the graph** → it belongs in `src/lib`.

A promotion is its own commit, separate from whatever work revealed it (principle 4).

## Decision records

`docs/decisions/NNNN-slug.md`, copied from `0000-template.md`. **Every choice a reader would
otherwise reopen gets a record, including behavior the owner decided**: an approach, a rejected
alternative, how a command or the export behaves. Records double as the behavior spec, and a brief
quotes the one that governs its step. A record ported from mulch cites its mulch number.

- **Find the governing record before changing a behavior** (the recipe above). A change that
  contradicts one amends it in the same commit.
- **Amend, don't pile up.** A refinement edits the record in place and adds a dated line under
  `## Amendments`. A later record that changes part of an earlier one names it in its own Status,
  and the earlier record's Status says `amended by NNNN` and what. `superseded by` is for a record
  whose decision no longer holds at all.
- **Numbers are taken in order and never reused.** When several agents work at once, the
  orchestrator hands out the numbers ([agent-rules.md](agent-rules.md)).

## Untracked state — `tmp/`

Git ignores `tmp/`. It holds working state that has to outlive a session but isn't part of the
project: `tmp/handoff.md`, the owner's screenshots in `tmp/shots/`, and cloned reference docs in
`tmp/docs/` ([reference.md](reference.md)). A session's scratchpad is wiped when the session ends;
`tmp/` is not. Nothing in the build or tests reads it.

<!-- paths: src/lib src/audio src/workers src/state src/app src/ui/components src/ui -->
<!-- ↑ scripts/check verifies every path above exists. Keep it in sync with the Tiers table;
     a rename that misses this line fails the gate, which is the point. -->

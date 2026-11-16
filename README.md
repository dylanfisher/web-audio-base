# web-audio-base

A foundation to clone for browser audio apps. Every action is a replayable JSON command, with an
event log, stored undo/redo, chainable effect racks on any source or the master, and
deterministic offline export.

It is headless: the frontend stack (React, Tailwind, shadcn on Base UI) is installed and
configured, but no screens ship. A clone builds its own.

## Start a project from it

```sh
git clone https://github.com/dylanfisher/web-audio-base my-thing
cd my-thing
fnm use          # Node from .nvmrc
./scripts/setup  # dependencies, git hooks, the harness's Chromium
./scripts/check  # the gate
```

[docs/new-project.md](docs/new-project.md) covers the rest: keeping this repo as `upstream` to
merge fixes later, renaming, the version, and which docs to replace.

| Task                      | Command                        |
| ------------------------- | ------------------------------ |
| Run locally               | `./scripts/dev`                |
| Run the tests             | `./scripts/test`               |
| Tests for what changed    | `./scripts/test --changed`     |
| Drive it headless         | `./scripts/drive <file.jsonl>` |
| What exists, file by file | `./scripts/map`                |
| Everything, before done   | `./scripts/check`              |

## Extending

Each change below is a few files, and the compiler names most of the ones you miss. Read the
record first: it says what the change must keep true.

**Add an effect** ([0002](docs/decisions/0002-an-effect-is-a-registry-entry.md),
[0003](docs/decisions/0003-one-declaration-per-parameter-racks-hold-instances.md)).

1. Write `src/audio/effects/<name>.ts`, modeled on `trim.ts`: its parameters (named like
   `trim.gain`, each lane label unused elsewhere), its `settle`, and a `build` that returns the
   instance and disposes what it built.
2. Add it to `EFFECTS` in `src/audio/effects/registry.ts`. Racks, commands, history and storage
   pick it up from there, and the registry checks every entry at load.
3. Test it beside itself, as `trim.test.ts` does.

**Add a command** ([0007](docs/decisions/0007-every-action-is-a-json-command.md)).

1. Add its variant to the union in `src/app/commands.ts`, and the event it emits to
   `src/app/events.ts`.
2. In `src/app/wire.ts`, give it a class in `COMMAND_HISTORY`. A `group` command can ride in a
   `history.group`, so check its fields in `assertGroupedEdit` too.
3. Add its case to the switch in `src/app/execute.ts`, the only writer of `state`.
4. If it changes something stored, the field goes in `src/state/session.ts`
   ([0009](docs/decisions/0009-the-stored-session-is-this-builds-shape-or-discarded.md)) and a
   stage in `src/app/restore.ts`
   ([0010](docs/decisions/0010-history-is-bounded-session-checkpoints.md)).
5. Test it through the facade, in the `src/app/*.test.ts` file for its area, and through
   `./scripts/smoke` if it changes what is heard.

**Add a source parameter**
([0003](docs/decisions/0003-one-declaration-per-parameter-racks-hold-instances.md); with a lane,
[0005](docs/decisions/0005-lanes-share-one-clock-implementation.md)).

1. Declare it in `SOURCE_PARAMS` in `src/audio/params.ts`. Its default, `param.set`, its lane and
   its stored value follow from that one entry.
2. Wire it to its `AudioParam` in the `targets` map in `src/audio/chain.ts`. The build fails until
   you do.

**Add a worker** ([0016](docs/decisions/0016-wav-encoding-runs-off-the-main-thread.md)).

1. Write `src/workers/<name>.ts` as a message shell around a function in `src/lib/`, which Node
   tests call directly.
2. Construct it inline in the one host that uses it, as `src/app/wavEncode.ts` does:
   `new Worker(new URL("../workers/<name>.ts", import.meta.url), { type: "module" })`. A bundler
   rewrites that expression only where it is written, so a helper that took the URL would ship no
   worker. Hand the worker to `workerPort` (`src/app/workerPort.ts`).
3. Add the host to `HOSTS` in `src/app/workerPort.test.ts`, which holds the construction inline.
   No module worker here has run in Firefox yet, so try one there by hand.

## Where to read next

| Path                  | Purpose                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `AGENTS.md`           | The rules every agent (and person) works by, kept under 700 words.      |
| `docs/new-project.md` | Starting a project from this base, and merging its fixes later.         |
| `docs/map.md`         | Where things live, the tiers and their import rules, how to find one.   |
| `docs/decisions/`     | Why things are the way they are. Start with 0001.                       |
| `docs/writing.md`     | Comment voice, commit format, versioning.                               |
| `docs/agent-rules.md` | How an orchestrating session hands work to builder and reviewer agents. |
| `docs/reference.md`   | Which local docs answer which question, before the web.                 |
| `docs/principles.md`  | Why the principles in AGENTS.md hold.                                   |

## License

MIT. See [LICENSE](LICENSE).

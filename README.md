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

| Task                      | Command                        |
| ------------------------- | ------------------------------ |
| Run locally               | `./scripts/dev`                |
| Run the tests             | `./scripts/test`               |
| Tests for what changed    | `./scripts/test --changed`     |
| Drive it headless         | `./scripts/drive <file.jsonl>` |
| What exists, file by file | `./scripts/map`                |
| Everything, before done   | `./scripts/check`              |

## Where to read next

| Path                  | Purpose                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `AGENTS.md`           | The rules every agent (and person) works by, kept under 700 words.      |
| `docs/map.md`         | Where things live, the tiers and their import rules, how to find one.   |
| `docs/decisions/`     | Why things are the way they are. Start with 0001.                       |
| `docs/writing.md`     | Comment voice, commit format, versioning.                               |
| `docs/agent-rules.md` | How an orchestrating session hands work to builder and reviewer agents. |
| `docs/reference.md`   | Which local docs answer which question, before the web.                 |
| `docs/principles.md`  | Why the principles in AGENTS.md hold.                                   |

## License

MIT. See [LICENSE](LICENSE).

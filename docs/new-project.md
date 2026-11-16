# Starting a new project from this base

web-audio-base is a template you clone, not a package you install
([0001](decisions/0001-stack-and-the-mulch-port.md)). This page goes from a clone to a project of
your own that can still take fixes from the base. Adding effects, commands, parameters and workers
is covered in the README's [Extending](../README.md#extending) section.

## 1. Clone, and keep the base as `upstream`

```sh
git clone git@github.com:dylanfisher/web-audio-base.git my-thing
cd my-thing
git remote rename origin upstream
git remote add origin git@github.com:<you>/my-thing.git   # an empty repo you created
fnm use
./scripts/setup
./scripts/check
```

Keep the history. A copy without it (a fresh `git init`) can't merge later fixes from the base,
and every file would arrive as one commit with no record of why it is the way it is. The decision
records point at that history.

## 2. Rename it

The name `web-audio-base` is written in each place that uses it. List them with:

```sh
git grep -n web-audio-base
```

Rename every one in a single commit, because some of them have to match:

| Where                                                                     | What it names                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `package.json`, `index.html` `<title>`                                    | The package and page. `scripts/drive` waits for that exact `<title>`.                       |
| `src/state/repository.ts`, `src/app/boot.test.ts`, `scripts/smoke.d/*.js` | The IndexedDB database. A new name keeps the two apps' stored sessions apart on one origin. |
| `src/lib/sessionArchive.ts` and its test                                  | The session file's magic bytes and media type.                                              |
| `src/lib/exportName.ts`                                                   | The default export filename.                                                                |
| `src/app/wavEncode.ts`, `src/app/boot.ts`, `src/main.tsx`                 | A worker name and two error messages.                                                       |
| `scripts/test`, `scripts/smoke`, `scripts/profile`                        | Cache and temp directory names.                                                             |

Leave `web-audio-base` where it names the base itself: in `docs/decisions/` and wherever a doc
says where something came from.

## 3. The version

`.githooks/pre-commit` refuses a commit on `main` that doesn't raise the version, so it can't be
reset to `0.1.0` in place. Keep counting from the base's version; the number only has to rise
([writing.md](writing.md#versioning)). The rename commit is a `chore`, so a patch bump.

## 4. Make the docs yours

- **`README.md`**: rewrite it for the new project. Keep the commands table.
- **`AGENTS.md`**: keep it. Change what is no longer true (a dependency added, a boundary dropped)
  and keep it under 700 words.
- **`docs/plan.md`** is the plan the base was built by. Delete it, and write the new project's
  plan in its place when there is one.
- **`docs/decisions/`**: keep every record. They describe the code you inherited. New records
  continue the numbering, so the first one is the next free number, not `0001`.
- **`LICENSE`**: MIT. Keep the base's copyright line, and add yours if the license or owner
  changes.
- **`docs/reference.md`** and `tmp/docs/`: run the clone block once in the new checkout.
  `tmp/` is never committed.

## 5. Build the screens

No screens ship. A clone's components go in `src/ui`, read store slices, and send commands through
`app`; nothing on screen writes `state` directly
([0007](decisions/0007-every-action-is-a-json-command.md)). Add shadcn components with
`pnpm dlx shadcn@latest add <name>` then `pnpm format:write`; they land in `src/ui/components/`,
which is never hand-edited. Colours go in
`src/ui/tokens.css` and nowhere else. [map.md](map.md) has the tiers and their import rules.

## 6. Taking fixes from the base later

```sh
git fetch upstream
git merge upstream/main
```

Expect two kinds of conflict:

- **`package.json` version.** Keep the higher of the two, then bump it once for the merge.
- **Files you renamed in step 2.** Keep your name and take the rest of the base's change.

Run `./scripts/check` after the merge, before committing it. A fix you make in the clone that
belongs in the base goes into the base first, as its own commit, then reaches the clone through
this merge. That keeps the two from drifting.

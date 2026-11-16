# Writing — comments, docs, commits

Agents copy the prose around them as faithfully as the code. A comment that reads like a riddle
gets imitated by the next file, and a few hundred edits later the whole codebase sounds that way.
Settle the voice early and write it down here, so there is one thing to match.

These are the defaults. Change them to fit the project; don't add a second style guide next to them.

## Voice

Applies to code comments, docstrings, READMEs, `docs/`, and commit bodies.

- **Plain and direct.** Write for a competent teammate new to this code, reading quickly. Short
  sentences, present tense, active voice.
- **Comments say why, not what.** A constraint, an invariant, a workaround and what it works around,
  a consequence that isn't visible from the line itself. If the code already says it, delete the
  comment.
- **Comment density matches the neighbors.** Public API gets a docstring. Internals get a comment
  only where a reader would otherwise get it wrong.
- **Literal, not literary.** No metaphors, aphorisms, or dramatic framing. "Retries three times
  because the upstream API drops ~1% of requests," not "the gatekeeper stands guard against chaos."
- **No history in the code.** "Added for the billing fix," "now uses X instead of Y," "as discussed"
  — that belongs in the commit message, where it is dated and attached to the diff.
- **Words to avoid:** robust, seamless, leverage, ensure that, it's worth noting, load-bearing,
  crucially, elegantly, simply. Say the specific thing instead.
- **Spelling:** US English.

## Commits

Format: [Conventional Commits](https://www.conventionalcommits.org/).

```
<type>(<scope>): <summary>

<body>

<footer>
```

| Type       | For                                           |
| ---------- | --------------------------------------------- |
| `feat`     | New behavior a user or caller can see         |
| `fix`      | A bug fix                                     |
| `refactor` | Behavior unchanged, structure changed         |
| `perf`     | Faster or smaller, behavior unchanged         |
| `test`     | Tests only                                    |
| `docs`     | Documentation only                            |
| `build`    | Dependencies, build config                    |
| `chore`    | Anything else that doesn't touch shipped code |

- **Summary:** imperative mood ("add", not "added"), lowercase after the colon, no trailing period,
  72 characters max for the whole title line. It completes the sentence "This commit will…".
- **Scope:** optional. When used, it's a tier name from [map.md](map.md): `lib`, `audio`,
  `workers`, `state`, `app` or `ui`. Never a filename.
- **Body:** required unless the title says everything. Explain why the change was made, what
  alternatives were rejected, and anything a reviewer should look at closely. Don't list the files
  changed — the diff does that. Wrap at 72.
- **Footer:** `BREAKING CHANGE: <what breaks and how to migrate>`, or `Refs NNNN` for the decision
  record the change implements. No `Co-authored-by:` for an agent.
- **Enforced** by `.githooks/commit-msg` (type, scope, case, period, length). `./scripts/setup`
  points git at `.githooks/`.
- **One logical change per commit.** Formatting, renames, and tier promotions go in their own
  commit, separate from the work that prompted them.

```
feat(audio): chain a rack onto any source or the master

A rack used to end at the master only. Each source now owns one, so a
clone can process a stem before it is mixed. The offline render builds
the same racks through the same constructor, so an export still matches
what was heard.

Refs 0004
```

## Versioning

[Semantic Versioning](https://semver.org): `MAJOR.MINOR.PATCH`. The version lives in
`package.json`, and changes only through `pnpm version <major|minor|patch> --no-git-tag-version --no-git-checks`,
which AGENTS.md's Commands table names. `.githooks/pre-commit` refuses a commit on `main` that
does not raise it, compared as numbers field by field. An amend is compared with the parent of the
commit it replaces, so amending a commit that already bumped passes ([0018](decisions/0018-the-version-hook-wants-a-rise-and-reads-an-amend.md)).

**Every commit bumps the version, in the same commit.** The commit type decides by how much:

| Commit                                                        | From 1.0.0 | Before 1.0.0 |
| ------------------------------------------------------------- | ---------- | ------------ |
| Breaking: `!` after the type, or a `BREAKING CHANGE:` footer  | major      | minor        |
| `feat`                                                        | minor      | patch        |
| `fix`, `perf`                                                 | patch      | patch        |
| Everything else: `refactor`, `test`, `docs`, `build`, `chore` | patch      | patch        |

- **Start at `0.1.0`.** Below 1.0 anything may change, which is what the Pre-release boundary in
  AGENTS.md already allows. Release `1.0.0` when that boundary is deleted, at the first production
  release.
- **A commit or merge holding several changes takes the largest bump among them,** once. Two
  `feat`s and a `fix` in one merge is one minor bump, not three.
- **Orchestrated work:** builders don't bump on their branches, because every parallel branch would
  edit the same line and conflict at merge. The orchestrator bumps in the merge commit
  ([agent-rules.md](agent-rules.md)).

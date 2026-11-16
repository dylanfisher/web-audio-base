# 0018. The version hook wants a rise, and measures an amend against the commit it replaces

- **Date:** 2026-11-15
- **Status:** accepted

## Context

Every commit on `main` bumps the version in the same commit (docs/writing.md#versioning), and
`.githooks/pre-commit` enforced that by refusing a staged version equal to HEAD's. That refused
every `git commit --amend` on `main`: the commit being amended already carries the bump, so the
staged version equals HEAD's. It also passed a version that went down or sideways, because it
checked only that the version changed. Git tells a pre-commit hook nothing about an amend: no
argument and no variable.

## Decision

The hook, on `main` only, refuses a staged version that is not greater than the base version,
comparing `MAJOR.MINOR.PATCH` as numbers field by field. A version that is not three numbers is
refused, since that is all the hook compares. The base is HEAD's `package.json`, or for an amend
the one in HEAD's parent. A commit with no base version passes.

An amend is read off the hook's parent process, which is the `git commit` being run: git runs the
hook as its direct child. The arguments come from `/proc/$PPID/cmdline` where it exists (exact,
NUL-separated) and from `ps -ww -o args=` otherwise. `--amend` or an unambiguous prefix of it
(`--am`, `--ame`, `--amen`) is an amend. An alias reaches the hook re-executed as `git commit`
with the alias expanded, so it is read the same way.

## Alternatives considered

- **Pass when HEAD itself bumped**: rejected; the next ordinary commit after a bump would pass
  unbumped too, which is the case the hook exists to refuse.
- **`GIT_AUTHOR_DATE` equal to HEAD's author date**: git does export it to the hook, and an amend
  keeps HEAD's. Rejected; `--reset-author` breaks it, `-C HEAD` fakes it, and two commits in one
  second collide.
- **Moving the check to `prepare-commit-msg`**, which is told `commit HEAD` on an amend: rejected;
  it is told the same for `-c HEAD` and `-C HEAD`, and `--no-verify` does not skip it.
- **A string comparison or `sort -V`**: rejected; a string comparison puts 0.1.10 before 0.1.9,
  and macOS's bash and sort are old enough that the arithmetic is safer done by hand.

## Consequences

On macOS, where `ps` joins arguments with spaces, a `-m` message holding the bare word `--amend`
reads as an amend, and an unbumped commit on top of a bumped one would pass. Builder branches
stay exempt, since the orchestrator bumps in the merge commit (docs/agent-rules.md). A pre-release
version such as `1.0.0-rc.1` is refused until the hook learns to compare one.

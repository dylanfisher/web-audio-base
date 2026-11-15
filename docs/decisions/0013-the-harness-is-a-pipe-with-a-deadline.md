# 0013. The harness is a pipe with a deadline, and assertions live in the smoke

- **Date:** 2026-11-15
- **Status:** accepted

## Context

The instrument is headless, so the only way to hear it in a real browser is to drive one. An
agent, the gate and a person debugging all need the same way in, and none of them can afford a
run that hangs or one that passes against the wrong build. Mulch settled this in its records
0010, 0012, 0036, 0376 and 0380.

## Decision

`./scripts/drive` is a transport. It boots the preview build in headless Chromium with
`window.__BASE_DRIVE__` set, and streams JSONL in and out through `window.base`. It knows nothing
about sources or effects. Every assertion lives in `./scripts/smoke`, which runs drive as a
subprocess and reads back what it printed.

- **Lines in.** A bare command, an envelope, `{"after": s, "cmd": …}` (an `at` read off the page's
  clock at send time), `{"wait": s}` (block until the clock has moved), `{"probe": true}`, and
  `{"peek": source}` or `{"peek": null}` for the master rack. A peek's Maps leave as objects.
- **The attach contract.** `window.base` exists only with the flag or in dev. `--expect-no-attach`
  boots without the flag and fails if it is there. It first waits for `#root` to say
  `data-instrument="ready"`, which `src/main.tsx` sets once the instrument exists, so a page that
  never booted cannot pass.
- **Nothing hangs.** Every run has a deadline (`--deadline`, 180 s by default, none for `--repl`)
  and dies at it naming the stage it was in. The smoke proves it with a run whose input never
  comes. Only a bare invocation or `--repl` reads stdin.
- **The right build or none.** dist/ is rebuilt when src/ is newer. A preview server on 4173 is
  reused only when its index.html is this checkout's byte for byte, because the bundle names are
  content hashes. Otherwise drive serves dist/ on a port of its own and stops it on exit. `--dev`
  and `--url` drive a server someone else runs. The smoke builds once, then runs its drives at
  once.
- **Every page starts empty.** Each run is a new browser context, so its IndexedDB is empty and
  hydration restores nothing another run left behind.
- **A dead audio device is said once** (`scripts/smoke.d/audioDevice.js`). A wait on the clock is
  abandoned only when Chromium has reported the device lost and two reads of the clock 500 ms
  apart agree. A clock that is just slow keeps its minute.
- **The drive step is the local gate's alone.** `./scripts/check` skips it when `CI` is set,
  because every number it checks is a clock, and a shared runner's clock doesn't speak for it.
- **A failed assertion prints all the evidence it had**, not just the threshold that tripped.

## Alternatives considered

- **Assertions inside drive**: rejected. The transport would grow a copy of the instrument's
  vocabulary, and every new behavior would edit the pipe.
- **Reusing any server on 4173 whose title matches** (mulch): rejected. With worktrees side by
  side it accepts another checkout's build, and the gate passes on code it never loaded.
- **`--stop`, killing other drives by command line** (mulch): not ported. A command line can't
  tell this checkout's drive from another worktree's, and nothing may kill a process it didn't
  start. The deadline is the recovery path instead.
- **`--route` and canvas shots**: not ported. No screens ship, so `--shot` writes the page only.
- **Running the browser half on a hosted runner**: rejected for the reason above.

## Consequences

A command file is a test, a macro and a repro, and the same file drives a live page now and, from
5b, an offline render. A new behavior's browser proof is a fixture line and an assertion in the
smoke. A clone that adds screens adds canvas shots and routes back to drive.

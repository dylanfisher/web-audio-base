# Plan: port mulch's foundation

The port of `~/projects/mulch`'s foundation into this repo, as decided in
[0001](decisions/0001-stack-and-the-mulch-port.md). Run under
[agent-rules.md](agent-rules.md): one orchestrating session, up to three builders at once in
worktrees, a fresh reviewer per build, the orchestrator merges with the bump and runs the gate.

## How to run it

- **"run step 2b"** builds one step. **"run phase 2"** builds a phase's steps in order, running
  the ones marked _parallel_ at the same time.
- A step is done when it is merged on `main` and `./scripts/check` is green. The orchestrator
  writes the merge sha beside it and logs owner feedback in the Log, dated.
- **Stop** and ask the owner when a step needs a product decision this plan doesn't settle, when
  a review fails twice for the same cause, or when a mulch behavior can't be ported without
  dragging in something this plan drops.

## Standing rules for every step

- **Port by reading mulch, never by copying a file whole.** Each step names its mulch files. Read
  them, carry over what the step keeps, and write the file fresh with its `@role` line. A comment
  that cites a mulch decision cites the base record that replaces it, or nothing.
- **Vocabulary:** deck → source, `DeckId` → `SourceId`, `deck.*` commands → `source.*`,
  `RackId = SourceId | null` (null is the master). No yard, emoji, loop, clip, player, sequence,
  ground, sync, growth, drift, look, moire, lull or picture fields survive anywhere.
- **Dropped everywhere:** decks as such, loops, crop, flatten, clips, the mulcher/player, BPM
  analysis, the visualizer and every canvas, every concrete mulch effect and worklet, the
  automator, lull holds, the render PNG, mulch's UI copy files.
- **Each step writes the decision record it is assigned**, distilled from the mulch records it
  names, and cites their mulch numbers. As long as the decision is, and not a line longer.
- When a step makes something in `knip.jsonc`'s ignore list imported, it deletes that entry.
- Builders on two or more files run on Opus; reviewers, fixes and searches on the Sonnet default.

## Phase 1 — pure lib (no context, no state)

- [x] **1a** _parallel_ (`69db0bc`) — lib leaves: `guards`, `range`, `records`, `channels`, `random`
      (mulberry32), `crc32`, `settle` (SETTLE_FLOOR_SECS, rackSettleSecs), `audioFile`, `source`
      (BlobId, import-id minting, `SourceRef = {blobId} | {gen}`), `waveform` (generated test tones),
      and `progress` (RenderProgress and renderRate, lifted out of mulch's `copy.ts`). Tests ported
      with each. No record.
- [x] **1b** _parallel_ (`ad8c89c`) — lib render maths: `wav`, `fade`, `fingerprint`, `peaks` (peaks,
      peakMagnitude, rmsMagnitude, crestFactor; no spectral functions), `automation` (lanes and
      `normalizeAutomationLane`). Tests ported. No record.
- [x] **1c** (`2f86664`) — `scripts/closures` wired into `./scripts/check` as its own step, and
      `scripts/bench` trimmed to the fingerprint, peaks, encodeWav and generated-tone kernels (never
      in the gate). Depends on 1b. No record.

## Phase 2 — the audio graph

- [x] **2a** (`1956c5a`) — `audio/ramp`, `audio/transport` (no MAX_PLAYER_STEPS), `audio/effects/contract`
      (ParamSpec without `beat`/`seeded`; EffectInstance input/output/setParam/endGesture/
      automationTarget/meter/dispose; Effect id/label/params/build/settle; no width or icon),
      `effects/rackFake`, `effects/trim` (one GainNode, `trim.gain` 0–2, default 1, a linear lane,
      label "Trim"), `effects/registry` (`EFFECTS = [trimEffect]`, the derived id unions,
      `validateEffects` minus drift/look/presence). **Record 0002**: an effect is a registry entry
      (mulch 0011, 0016, 0049, 0239).
- [x] **2b** (`06b362f`) — `audio/params` (`SOURCE_PARAMS`: `source.gain` 0–1.5 default 1 with a lane;
      `PARAMS` composition, unique ids and lane labels, `paramKey`, `paramReachable`,
      `effectParamDefaults` without seeding) and `effects/rack` (add takes the plugin object,
      rewire-or-restore, bypass drops edges only, permutation-checked reorder, rebuild owed to the
      gesture end). Port the rack.test rewiring matrix; rebuild and meter paths use throwaway plugins
      defined in the test. **Record 0003**: one declaration per parameter, one value per
      (instance, parameter), racks hold instances (mulch 0023, 0030, 0065, 0090, 0102, 0104, 0203's
      lesson: type-only imports).
- [x] **2c** (`193e155`) — `audio/chain` (`buildSourceChain`: rack → gain → mute → destination, analyser
      above the mute; effects are pre-fader), one shared lane clock (from mulch `deckLanes` and
      `masterEffects`, which duplicate it), `masterEffects`, `context` (`createLiveContext`,
      `createMasterBus`: master rack → sum → limiter → tanh clip; meter before the limiter;
      `MasterPeek` is left/right/level), and `scripts/arch` GRAPH_CALLERS for `createMasterBus`,
      `buildSourceChain` and `createEffectRack`. **Record 0004**: one signal chain for live and
      offline (mulch 0011, 0320, 0321, 0386). **Record 0005**: automation lanes run on one shared
      clock, freeze at a halt and are armed by the offline pump (mulch 0022, 0024, 0035, 0040,
      0071, 0079).
- [x] **2d** (`40a4b54`) — `worklet` + `worklet.test`, one worklet: the started/ended reporter (mulch
      `loop-reporter.js` without cycle counting), `sourceReporter`, `sourceReport` (StopReason
      ended/command/paused), `sourceVoice` contract, `sourcePeek` (refilled, never cleared), a fresh
      `source.ts` (~200 lines; borrow mulch `deck.ts`'s LOOKAHEAD start, halt(reason) and lane
      hold/release), `sourceDouble`/`sourceHarness`, `decodeCache` (LRU, one decode in flight;
      `lib/mp4` sniff included). GRAPH_CALLERS gains `createSourceVoice`. **Record 0006**: the audio
      thread alone reports a start, and a restart is not a stop (mulch 0011, 0032, 0052, 0088).

## Phase 3 — the headless app

- [x] **3a** (`32ec292`) _parallel with 2c–2d_ — `app/clock`, `app/bus` (seq/at/wall stamps, 4096 ring),
      `app/events` and `app/commands` skeletons (`error`, `xrun`; the `{at?, cmd}` envelope),
      `app/queue`, `app/wire` (`COMMAND_HISTORY` exhaustive over the union, `satisfies`), `stats`.
      Tests: clock, bus, queue. **Record 0007**: every action is a JSON command, `app` is the only
      writer, the bus ring is the log, reads are probe/peek (mulch 0009, 0014, 0060, 0063, 0070).
- [x] **3b** (`8bab40e`) — `state/session` (the proposed base Session: activeSource, sourceList
      `{id, name}`, sources `{params, effects, source}`, master `{effects}`; SessionEffect
      `{id, effect, bypassed, params, automation}`; `exactKeys` strictness; `sessionBlobIds`;
      `validateSession`) and `state/store` (zustand/vanilla; source helpers; `patchSource`,
      `patchRack`, add/remove/reorder/activate, `replaceSession`, `SessionReader`). No spent-id
      list: ids are opaque and caller-supplied. **Record 0008**: a source id is opaque, durable and
      caller-supplied, and the session's list is the only registry (mulch 0019, 0029; replaces
      0082). **Record 0009**: the stored session is this build's shape or it is discarded (mulch
      0017, 0026, 0043).
- [x] **3c** (`0756b17`) — `app/execute` (one exhaustive switch; the source door check), `refusals`,
      `runtime` (no render host, no verifyRestorable), `facade` (send/probe/stats/on/ring/pump) with
      the engine null. Commands: `source.add/remove/reorder/activate/mute/rename`. Tests: sources
      (from mulch `decks.test`), facade. No record; 0007 governs.
- [x] **3d** (`f692421`) — `app/audioEngine` (the Engine contract without loop/player/sync/ground/growth
      methods), `engineDouble`, `engine` (about half of mulch's), `boot`, and `main.tsx` building
      the instrument and attaching `window.base` behind `window.__BASE_DRIVE__` or DEV. Commands:
      `source.load` (blob or tone), `play`, `play.toggle`, `pause`, `stop`, `seek`;
      `session.rewind`. Tests: engine (trimmed), boot. 0006 governs.
- [x] **3e** (`046f8d4`) — racks through commands: `param.set` via `targetOf`, `effect.add/remove/reorder/
  bypass` on any source and the master, `rackRebuild`, `session.silence`, `rackProbe`. Tests:
      effects, effectMaster, rackRebuild. 0003 and 0004 govern.
- [x] **3f** (`bae9355`) — automation commands (`automation.set/span/bounds`, mulch `automationEdit` without
      `drawn`). Tests: automation (trimmed). 0005 governs.

## Phase 4 — history and persistence

- [x] **4a** (`57a30ab`) — `app/history` (`SessionHistory` of whole-session checkpoints, cap 100, gesture
      coalescing, lazy take; `gestureOf` without player/sequence), `app/restore` (STAGES rebuilt
      from scratch: load, params, rack; master rack; activate). Tests: historyLedger, restore.
      **Record 0010**: history is bounded session checkpoints restored through the graph and never
      stored, and a gesture is one entry (mulch 0021, 0067, 0304, 0308, 0405).
- [x] **4b** (`9f440e7`) — history in the facade: `history.undo/redo/group`, `gesture.end`,
      `restorePositions` (undo keeps playing sources playing). Tests: history. 0010 governs.
- [x] **4c** (`c451743`) — `state/repository` (database `web-audio-base`; `sessions` and `blobs` stores; GC
      with history's retained blobs), autosave, hydration through `restoreInto`, `session.save`,
      discard with `session.discarded`. Tests: repository (fake IndexedDB), persistence. **Record
      0011**: blobs are the bytes imported, stored apart from the session and decoded once (mulch
      0017, 0032, 0043, 0047).
- [x] **4d** (`5095faa`) — portable archive: `lib/sessionArchive` keyed on `sources`, `session.import` staged
      and validated, `exportSession`/`ingestSession` on the facade. Tests: archive round trip,
      portable. **Record 0012**: the portable session is a strict native container (mulch 0020).
- [x] **4e** (`ba649f9`) — `source.duplicate`, `effect.duplicate`, `effect.move`, replayed through restore.
      Tests: effectDuplicate and the duplicate cases. 0003 and 0010 govern.

## Phase 5 — render, export and the harness

- [x] **5a** (`79b3100`) — `scripts/drive` (`window.base`, `__BASE_DRIVE__`; `{"peek": source | null}`;
      page-only `--shot`), `scripts/smoke` Node half (no-attach, stalled deadline, a param fixture,
      a source load/play/stop/ended fixture), wired into `./scripts/check` as a `drive` step skipped
      when `CI` is set. The `.oxlintrc.json` override for `scripts/smoke.d/**` returns. **Record
      0013**: the harness is a pipe with a deadline, and assertions live in smoke (mulch 0010, 0012,
      0036, 0376, 0380).
- [x] **5b** (`f7bee9f`) — `app/render` (RenderSpec, 48 kHz stereo, suspend/pump/resume on quantum
      boundaries, serial decode, release through `source.remove`, no PNG), `render` on
      `window.base`, `drive --render`, a render-smoke fixture with a blessed golden. Tests: render.
      **Record 0014**: offline render is the same instrument on its own context, and it is checked
      by fingerprint, never by hash (mulch 0013, 0068, 0071, 0099, 0112's `fromSecs`).
- [x] **5c** (`c056587`) — `scripts/smoke.d` infrastructure (harness, page, audioDevice, browser with lanes
      and a facade-only prelude: no file input), then `parity` (every 16-bit sample of the WAV
      against the rendered samples). 0013 and 0014 govern.
- [x] **5d** (`e72193b`) — `app/exportAudio` (settle bound from the audio tier, a play per loaded source),
      `lib/exportName` without yard fields, `exportAudio` and `exportName` on `window.base`, and the
      `exportAudio` and `exportRelease` scenarios. Tests: exportAudio (trimmed), exportName.
      **Record 0015**: an export is a take of the whole session, warmed up to the settle point, with
      its rate measured (mulch 0077, 0216, 0227, 0239, 0315).
- [x] **5e** (`07f6cae`) _parallel with 5f_ — generalized render scenarios: two sources summing into the
      master (from `renderDecks`), `renderTone`, the master-bus half of `renderMaster`,
      `renderLanes`, `leaks` (source add/remove), `save` and `reload`. 0014 governs.
- [x] **5f** (`ed724f2`) _parallel with 5e_ — the encode worker: `workers/wav` encoding through
      `app/workerPort`, constructed inline at its call site, used by render and export. New work, not
      a port. **Record 0016**: WAV encoding runs off the main thread (mulch 0354's port shape).
- [x] **5g** (`6ed3d11`) — `scripts/profile` (trimmed: sources loaded through the facade, churn on sources and
      the trim effect), `profile.d/trend.js`, `.githooks/pre-push` (`BASE_NO_PROFILE`; always exits
      0). Runs alone. **Record 0017**: the gate asserts counts and the profiler measures against its
      own history (mulch 0050, 0051).

## Phase 6 — close out

- [x] **6a** (`c1fd1f3`) — README gains "Extending": add an effect, add a command, add a source parameter,
      each pointing at its record. `./scripts/map` reads clean, `knip.jsonc` lists only what is still
      unimported, and `/code-review` and `/simplify` run over the whole port, with fixes in their own
      commits.

Deferred, not planned: `scripts/measure`, which returns when a clone has a UI budget to measure.

## Log

- 2026-11-15: plan written from four surveys of mulch (app, state, audio, render/harness). Owner
  decisions: automation lanes kept on one shared clock; sources are an opaque id and a name
  playing a blob or a generated tone; session archive, duplicate/move and an encode worker in;
  measure deferred; Phosphor stays installed for later, and effects carry no icon or width.
- 2026-11-15: phase 1 merged. 1a and 1b ran in sequence, not in parallel: 1b's files import 1a's
  `channels`, `guards` and `range`. Builder calls to settle: mulch's fixed-pitch `tone` generator
  is not ported (sources carry no pitch parameter; it returns with one in 2b if the owner wants
  it), and `automationValueAt` is dropped with the screens that read it. For later briefs: 3b's
  `SessionEffect` has no home for the lane bounds 3f's `automation.bounds` stores (mulch keeps
  `laneBounds` beside the lane), so the owner must settle it before 3b. 5c re-exports `WAV_BITS` from
  `wav.ts` for `parity`, and 5d may want `toDb` from `fingerprint.ts`. 5a's builder fixes three
  silent misses `scripts/closures` still has before the first real closure lands: a spread
  (`[...GEN]`) read as a member access, a parameter default (`(a = GEN) =>`) counted as a binding,
  and bindings not scoped to their function.
- 2026-11-15: owner settled lane bounds for 3b and 3f, choosing "Beside the lane": SessionEffect
  and each source carry `laneBounds: {[param]: {min, max}}` next to `automation`, as mulch does.
  Phases 2 to 6 run one builder per phase, building its steps in order on one branch; the
  orchestrator merges each step separately.
- 2026-11-15: owner on 2c's lane clock: "keep what is built and continue". Each source's lanes
  freeze at that source's halt and the master's ride the context clock; "one shared clock" means
  one lane-clock implementation, not one session-wide clock. 0005's title says so.
- 2026-11-15: phase 2 merged. The first review failed 2c on `createLiveContext`, missing with no
  stated reason; 0004 now says it lands in `context.ts` with its first reader in 3d, and a second
  review passed. Builder calls: `transport.ts` arrived in 2c and 2d, not 2a, for want of a reader;
  the trim parameter is labelled "Trim" so its lane label differs from `source.gain`'s; the voice,
  not the engine, decides a restart is not a stop (0006). For later briefs:
  - Each of these returns with its first reader, keeping knip clean: `createLiveContext` (3d),
    `RENDER_QUANTUM` (5b), `clearMasterPeek`/`clearSourcePeek` (3c/3d), `assertEffectInstanceId`
    (3b/3c), `effectSettleSecs` (5d).
  - 3d adds `src/app/engine.ts` to GRAPH_CALLERS for `createMasterBus` and `createSourceVoice`,
    awaits `loadWorklets(ctx)` before building a voice, and writes `playing` from the reporter's
    `started`/`stopped` alone. Check by hand at 3d: a dev and a preview build both register
    "source-reporter" (nothing has run in a browser yet).
  - 3e: master instances go through `bus.effects`; check `paramReachable` before writing.
  - 3f: apply `playedLane` with the bounds before handing a lane to `scheduleAutomation`.
  - 4a: `chain.heldEffects()` and `masterEffects.held()` exist. 5b's pump calls
    `voice.armAutomation()` and `bus.effects.armAutomation()` every `AUTOMATION_REARM_SECS`.
- 2026-11-15: owner on mute: "Saved, undoable". A source's `muted` is durable (0009).
- 2026-11-15: phase 3 merged. The first review failed 3d: a pause inside a play's start lookahead
  left `paused` stale; `SourceVoice.pause` now returns what it held, and a second review passed.
  Builder calls: `source.load`'s payload is `ref` (`{t:"source.load", source, ref:{gen}}`), since
  `source` is the id; a fresh session holds no source; a blob load is refused on the log until
  4c (0007); `refusals`, `Stats` moved to their first readers. Check by hand: in `./scripts/dev`
  and in `pnpm build && pnpm preview`, `window.base` exists, and after `source.add`,
  `source.load` with `ref:{gen:"sine"}`, a click and `source.play`, a tone sounds and
  `base.probe().sources.a.playing` is true. For later briefs:
  - 4a: restore STAGES include mute, and lanes then their bounds (`automation.set`, then
    `automation.bounds`); export `rackRebuild`'s `armInstanceLanes`; port `prepareRestore`,
    `restoreMaster`, `sameRack`, and export `effectSnapshot`.
  - 4b: split wire's `durable` class into `group` and `alone`; `gesture.end` also ends the
    history gesture.
  - 4c: wire the blob reader into `source.load` (`engine.loadBlob` exists), load epochs and
    pending-load tracking for `stats().decoding`, the database beside the worklets in boot.
  - 4d and 5b need `SessionSnapshot` (session plus blobs). 5b adds
    `AudioEngine = Engine & {syncReports, armAutomation}` and awaits `loadWorklets` offline.
  - Review nits left open: 0009 doesn't say whether `laneBounds` must sit on a parameter's step.
- 2026-11-15: owner checked phase 3 by hand: "the browser run and sine tone worked".
- 2026-11-15: owner on 4c and 4d: a replay that fails during hydration, "Log it, restore the
  rest"; the archive file extension, "Leave undecided" (each clone picks its own with its picker).
- 2026-11-15: phase 4 merged. The first review failed 4b: a successful group bumped every load
  epoch and silently dropped unrelated blob loads; only a rollback overtakes now, and a second
  review passed. The fixes also keep ingested-but-unnamed blobs from GC, log an overtaken undo,
  redo or import, block autosave after a failed hydrate, and retry a failed save. Storage moved
  out of the facade into `src/app/persistence.ts`; `createInstrument(clock, makeEngine?,
  {wall?, repository?})`. `restoreInto` is not ported: hydration replays `restorationCommands`.
  Check by hand, in `./scripts/dev`:
  - `await base.ready`, `id = await base.ingest(file)` with a real .wav, `source.add`, then
    `source.load` with `ref:{blobId:id}`; after a click `source.play` sounds the file. Reload:
    `base.probe().sources.a.source.blobId === id`, and DevTools shows `web-audio-base` with
    `sessions` and `blobs`.
  - `f = await base.exportSession("t.wab")`; in a cleared site, `h = await base.ingestSession(f)`,
    `base.send({t:"session.import", archive:h})`, and the source plays.
    For later briefs:
  - 5b: expose `snapshot()` (internal in persistence.ts) for `SessionSnapshot`; an offline build
    from a session can reuse `restoreVoice` (rackRebuild.ts).
  - 5a and 5e: `bootInstrument` takes an `IDBFactory`; each smoke page clears `web-audio-base` or
    uses a fresh profile. `execute` may return a promise: wait on `ready` or an event.
  - `facade.ts` is 499 lines of an 800 cap; add phase 5's surface in its own modules.
- 2026-11-15: owner checked 4c by hand: an ingested mp3 loads and plays ("that works and plays").
  `base.ingest` given a path string fails with a bare TypeError inside `isAcceptedAudioFile`;
  6a gives a non-File argument a plain refusal.
- 2026-11-15: phase 5 merged; the review passed first time. 5e found and fixed a phase 2 leak:
  the reporter processor ran forever, so every removed or restore-replaced source left a live
  AudioWorkletNode. The golden is re-blessed with `./scripts/smoke --bless`, reading its diff
  before committing. Owner asked for `./scripts/drive`, `smoke` and `profile` in the project's
  permission allowlist. Check by hand: in `./scripts/dev`, `await base.exportAudio({name:"t",
  secs:5, backSecs:0, fromStart:true, fadeInSecs:0, fadeOutSecs:0})` gives a WAV that plays,
  without freezing the page (Firefox has never run the module worker); `./scripts/drive --render
  2 --out <file>.wav fixtures/render-smoke.jsonl` writes an audible render. For 6a, the review's
  open findings, none blocking:
  - The pump's `syncReports()` calls are untested: all four can go and the gate stays green.
    Add a fixture where a source ends in a quantum that also carries a due `source.play`, and an
    end-of-render probe of a source that ran out in the last block.
  - Parity's `delta > epsilon` passes NaN; use `!(delta <= epsilon)`.
  - 0017 says no heap byte count is asserted, but exportRelease bounds one at 0.25 MB: amend
    0017 or drop the bound. The leaks scenario counts nodes after `source.remove` only; add an
    undo.
  - `renderOffline` leaves its host unreleased and pumps unobserved if the send loop throws.
  - `source.stopped` is stamped by the main thread; 0006 still says `ended` carries the plan's
    time. Record it or pass `at` through.
  - Nits: a "(mulch 0099)" citation in `exportAudio.js`; page.js restates 48000; `scripts/
    resolveSrc.js` flips to 755 under setup's `chmod +x scripts/*` and dirties the tree; lint
    warnings in `scripts/` (87, ungated) mostly come from `closures.d/scan.js` and `trend.js`.
- **6a merged** (`c1fd1f3`, 0.1.32). The review passed first time, with every fix reverted
  against its test. Each phase 5 finding is fixed; 0017 names exportRelease's byte bound as its
  one exception, and an ended `source.stopped` now carries the reporter's `at`. By hand: in
  `./scripts/dev`, `base.ingest("/some/path.wav")` rejects with "ingest takes a File, not a
  string"; `./scripts/setup` in a clean clone leaves `git status` clean. Left for the owner, not
  acted on:
  - An offline render records undo history nothing reads (a `history: false` option?).
  - main.tsx pumps the queue at 100 Hz while nothing is pending.
  - An undo rebuilds every voice rather than the changed ones.
  - `components.json` aliases hooks to `@/ui/hooks`, which `src/ui/components` may not import.
  - `.githooks/pre-commit` refuses `--amend` on main and does not check the version rose.
  - vite.config's icon-weight guard misses props after an `=>`; arch's colour regex scans CSS
    comments and `#anchor`; the links step word-splits targets; commit-msg rejects a
    one-character summary.
  - `.claude/settings.json` lacks the formatter's write command, and its deny list skips
    `.env.test`.
  - The renderReports wrapper writes the EventTarget natives back onto `MessagePort.prototype`
    rather than deleting them, and drops a held plan's transfer list. `renderOffline` still
    leaves its host unreleased if `applyFades` or `instrument.ready` throws (unreachable today).

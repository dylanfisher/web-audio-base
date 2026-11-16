# 0014. Offline render is the same instrument on its own context, checked by fingerprint

- **Date:** 2026-11-15
- **Status:** accepted

## Context

An export has to be what the session sounds like, and a test of the sound has to say what
changed, not just that something did. A render that ran a second graph would drift from the live
one (0004). A golden that is a hash fails on every machine whose float summing order differs, and
says nothing about what moved. Mulch settled this in its records 0013, 0068, 0071, 0099 and 0112.

## Decision

`renderOffline` (`src/app/render.ts`) builds a whole second instrument, the same facade and the same
engine, on an `OfflineAudioContext` at 48 kHz stereo, whatever the device runs at. It loads the
worklets first, sends a `RenderSpec`'s envelopes through `send()`, and returns the event stream, the
probes asked for, a fingerprint (`src/lib/fingerprint.ts`) and, if asked, the WAV bytes.

- **The pump rides the render.** Each moment something is due becomes a `suspend` on the first
  render-quantum boundary at or after it (`RENDER_QUANTUM`, 128 frames), so everything due in one
  block is delivered by one stop. Every `AUTOMATION_REARM_SECS` is a stop as well, where the pump
  calls `armAutomation` on every voice and the master rack, because no interval fires while an
  offline context renders (0005). Each stop drains the reporters (`syncReports`) before it pumps
  and again before it resumes (0006). A scheduled envelope at or past the end is refused, not left
  unheard.
- **Decodes are serial.** After each envelope is sent, and at each stop, the render waits until
  `stats().decoding` is zero, so a command after a blob load finds the source loaded.
- **A render gets bytes, never storage.** `blobs` seeds an in-memory repository that is discarded
  with the render. It doesn't autosave (`autosave: false`), so no save lands in the stream, and
  nothing it does reaches the live session's database. It records no undo history
  (`history: false`, 0010): nothing can ask a render to undo, so an undo or a redo in its
  envelopes is an `error` event. `snapshot()` on the instrument is the live
  session and exactly the bytes it names, which is what an export hands over.
- **The result is shaped after the graph.** `fromSecs` drops a head and the fades are applied to
  the rendered samples before anything measures or encodes them, so the fingerprint is the file's.
- **The host is released by hand.** A `source.remove` for every source, then each channel's
  samples are detached, because an offline context that loaded a worklet stays alive with its
  buffer and has no `close()`.
- **Checked by fingerprint, never by hash.** The smoke renders `fixtures/render-smoke.jsonl`,
  asserts the facts the fixture is built to produce (exact starts, frame count, onsets, the silence
  after), and compares the fingerprint with `fixtures/golden/render-smoke.json` at each field's
  tolerance. `./scripts/smoke --bless` rewrites the golden, and the diff is read before it is kept.
- **On the wire** a render is `window.base.render(spec)`, attached in `src/main.tsx` beside the
  instrument, with the WAV as base64. `./scripts/drive --render SECS [--out FILE]` resolves `wait`
  and `after` against a cursor from 0 and prints the fingerprint last.

## Alternatives considered

- **An export-only graph or scheduler**: rejected; it is the second signal path 0004 refuses.
- **A hash or a byte comparison of the WAV**: rejected; it fails on another machine's float
  summing order while every measurement agrees, and names nothing.
- **Handing the render the live repository**: rejected; a render is a second session, and its
  writes would land in the stored one.
- **A waveform PNG** (mulch): not ported. It was a picture for eyes, and the fingerprint is the
  assertion.

## Consequences

A render costs a second instrument and a context per call. A fixture written for the live host
renders as it is, so one file is a drive, a render and a test. A clone's new effect is in every
render with no change here. A `source.stopped` is stamped when the main thread hears it, not at
the audio thread's own time, so offline its `at` lands wherever the report crossed; a smoke
asserts a stop's reason, never its time.

## Amendments

- 2026-11-15: a render records no undo history. The owner's call: its instrument had taken a
  whole-session checkpoint per command that nothing ever read.

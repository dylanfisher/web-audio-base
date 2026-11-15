/**
 * @role An export against the render that produced it: the file, its offered name, the fade on
 *   each end, where behind the ear a take begins and how far its warm-up is shortened (0015).
 * @instead What an export leaves in the heap once the file has left → ./exportRelease.js, which
 *   runs after this one on the same page.
 */
import { AUTOMATION_REARM_SECS } from "../../src/audio/transport.ts";
import { EXPORT_NAME_BASE, EXPORT_NAME_SEPARATOR } from "../../src/lib/exportName.ts";
import { compareFingerprints, toDb, TOLERANCE_DB, WINDOW_SECS } from "../../src/lib/fingerprint.ts";
import { SETTLE_FLOOR_SECS } from "../../src/lib/settle.ts";
import { WAV_BYTES_PER_SAMPLE, WAV_FULL_SCALE, WAV_HEADER_BYTES } from "../../src/lib/wav.ts";
import { fail, report } from "./harness.js";

/** Five fingerprint windows, so a fade at each end leaves the middle one untouched. */
const EXPORT_SECS = 0.5;
/** Longer than a window, so the drop at each end is well clear of the tolerance. */
const EXPORT_FADE_SECS = 0.15;
/** How much of the fade's own attenuation each end has to show. */
const FADE_DROP_DB = 3;
/**
 * How long the warmed take warms for: what the export shortens "the whole performance" to, the
 * longest memory in this lane's racks, which hold a trim at most and so settle at the floor. It is
 * whole fingerprint windows, so the windows of that take land on those of a longer render of the
 * same commands and the two compare window for window.
 */
const SETTLE_SECS = SETTLE_FLOOR_SECS;
/**
 * How old the performance has to be before the warmed take is asked for: twice the settle, so the
 * ask and what it is shortened to are unmistakably different numbers. The lane's prelude waits for
 * it (./browser.js).
 */
export const SETTLE_ASK_SECS = SETTLE_SECS * 2;
/** How far past the take the longer render goes, so it is longer at both ends of it. */
const PAST_SECS = WINDOW_SECS * 3;
/** The source this scenario adds, plays and takes away again, so the page is left as found. */
const EXPORT_SOURCE = "export";
const EXPORT_GEN = "sine";
/** The three fields an offered name arrives in, as a shape: a second derivation of it would
 *  disagree across a minute boundary. */
const OFFERED_NAME = new RegExp(
  `^\\d{4}-\\d{2}-\\d{2}${EXPORT_NAME_SEPARATOR}${EXPORT_NAME_BASE}-\\d{4}` +
    `${EXPORT_NAME_SEPARATOR}${EXPORT_GEN}$`,
  "u",
);
/**
 * The source the lane's opening imported bytes into. It is exported beside the generated one on
 * purpose: a stored source loads asynchronously, and an export that ran its commands in one pass
 * would quietly render a take that source is missing from.
 */
const IMPORTED_SOURCE = "a";
/** Past one lane re-arm, the stop the pump already makes, so a report lands before the end. */
const PACED_SECS = AUTOMATION_REARM_SECS + EXPORT_SECS;
/** How loud a take has to be to count as a take rather than a file of silence. */
const AUDIBLE_PEAK_DB = -40;
/**
 * How far the export may sit from a render of the identical commands, as the level the two files
 * part by rather than a count of 16-bit steps: two renders of one spec sum floats in an order that
 * is the machine's, not this repo's. Both hold or the claim fails: the peak bounds any one sample,
 * and the RMS is what a render of a different graph parts by everywhere (mulch 0099).
 */
const MAX_PARITY_PEAK_DB = -48;
const MAX_PARITY_RMS_DB = -80;

export const exportAudioFile = async ({ page }) => {
  const run = await page.evaluate(
    async ({
      source,
      fade,
      gen,
      imported,
      paceSecs,
      past,
      scale,
      secs,
      WAV_BYTES_PER_SAMPLE,
      WAV_HEADER_BYTES,
    }) => {
      const base = window.base;
      const active = base.probe().activeSource;
      try {
        base.send({ t: "source.add", source, name: "Export" });
        base.send({ t: "source.load", source, ref: { gen, hz: 440 } });
        // The offered name is the active source's alone.
        base.send({ t: "source.activate", source });
        // Nothing is started: this is a session someone stopped before exporting, and the take
        // is still the whole session, because the export carries the intent to play.
        if ([source, imported].some((id) => base.probe().sources[id].playing)) {
          throw new Error("this scenario exports a session with nothing playing");
        }
        const offered = base.exportName();
        // Further back than this page has run, which is the performance's own beginning: these
        // takes are cold, so what is compared is the export and not a warm-up. Read at each call,
        // because the live clock goes on running through the renders below.
        const fromTheStart = () => base.stats().at + 1;
        const spec = {
          name: offered,
          secs,
          backSecs: fromTheStart(),
          fromStart: false,
          fadeInSecs: 0,
          fadeOutSecs: 0,
        };
        const exported = await base.exportAudio(spec);
        const { blobs } = await base.snapshot();
        const direct = await base.render({
          secs: exported.take.warmSecs + secs,
          fromSecs: exported.take.warmSecs,
          envelopes: exported.envelopes,
          blobs,
          wav: true,
        });
        const settleAt = base.stats().at;
        const warmed = await base.exportAudio({ ...spec, backSecs: 0 });
        const mirror = await base.render({
          secs: warmed.take.warmSecs + secs,
          fromSecs: warmed.take.warmSecs,
          envelopes: exported.envelopes,
          blobs,
        });
        const whole = await base.render({
          secs: warmed.take.warmSecs + secs + past,
          envelopes: exported.envelopes,
          blobs,
        });
        const faded = await base.exportAudio({
          ...spec,
          backSecs: fromTheStart(),
          fadeInSecs: fade,
          fadeOutSecs: fade,
        });
        const paced = [];
        await base.render({
          secs: paceSecs,
          envelopes: exported.envelopes,
          blobs,
          onProgress: (at) => paced.push(at),
        });
        // A lane anywhere in the session is a phase no window reconstructs, so the export warms
        // the whole performance rather than its settle.
        base.send({
          t: "automation.set",
          source,
          param: "source.gain",
          points: [
            { at: 0, value: 0.2 },
            { at: 1, value: 1 },
          ],
        });
        const refusedAt = base.stats().at;
        const refused = await base.exportAudio({ ...spec, backSecs: 0 });
        base.send({ t: "automation.set", source, param: "source.gain", points: [] });
        const bytes = new Uint8Array(await exported.file.arrayBuffer());
        const rendered = Uint8Array.fromBase64(direct.wav);
        return {
          offered,
          name: exported.file.name,
          type: exported.file.type,
          bytes: bytes.length,
          renderedBytes: rendered.length,
          parted: (() => {
            if (rendered.length !== bytes.length || bytes.length <= WAV_HEADER_BYTES) return null;
            const exportedPcm = new DataView(bytes.buffer);
            const renderedPcm = new DataView(rendered.buffer);
            let peak = 0;
            let energy = 0;
            let samples = 0;
            for (let at = WAV_HEADER_BYTES; at < bytes.length; at += WAV_BYTES_PER_SAMPLE) {
              const step = Math.abs(
                exportedPcm.getInt16(at, true) - renderedPcm.getInt16(at, true),
              );
              if (step > peak) peak = step;
              energy += step * step;
              samples += 1;
            }
            return { peak: peak / scale, rms: Math.sqrt(energy / samples) / scale };
          })(),
          plays: exported.envelopes
            .filter((cmd) => cmd.t === "source.play")
            .map((cmd) => cmd.source),
          exported: exported.fingerprint,
          direct: direct.fingerprint,
          faded: faded.fingerprint,
          rate: exported.rate,
          paced,
          cold: exported.take,
          fadedWarm: faded.take.warmSecs,
          settleAt,
          warmed: warmed.take,
          warmedFingerprint: warmed.fingerprint,
          mirror: mirror.fingerprint,
          whole: whole.fingerprint.rmsDb,
          refusedAt,
          refused: refused.take,
        };
      } finally {
        base.send({ t: "source.remove", source });
        if (active !== null) base.send({ t: "source.activate", source: active });
      }
    },
    {
      source: EXPORT_SOURCE,
      fade: EXPORT_FADE_SECS,
      gen: EXPORT_GEN,
      imported: IMPORTED_SOURCE,
      scale: WAV_FULL_SCALE,
      paceSecs: PACED_SECS,
      past: PAST_SECS,
      secs: EXPORT_SECS,
      WAV_BYTES_PER_SAMPLE,
      WAV_HEADER_BYTES,
    },
  );

  if (!OFFERED_NAME.test(run.offered)) fail(`the offered name is not its three fields`, run);
  if (run.name !== `${run.offered}.wav` || run.type !== "audio/wav") {
    fail("the export is not a wav named as offered", { name: run.name, type: run.type });
  }
  if (!run.plays.includes(EXPORT_SOURCE) || !run.plays.includes(IMPORTED_SOURCE)) {
    fail("the export did not start both loaded sources", run.plays);
  }
  const peak = Math.max(...run.exported.peakDb);
  if (!(peak > AUDIBLE_PEAK_DB)) {
    fail(`an export of a session with nothing playing peaked at ${peak}dB: silence`, run.exported);
  }
  const differences = compareFingerprints(run.direct, run.exported);
  if (differences.length > 0) {
    fail("the exported file does not sound like a render of its own commands", differences);
  }
  if (run.parted === null) {
    fail(`the export is ${run.bytes} bytes against the render's ${run.renderedBytes}`, run);
  }
  const partedPeakDb = toDb(run.parted.peak);
  const partedRmsDb = toDb(run.parted.rms);
  if (!(partedPeakDb <= MAX_PARITY_PEAK_DB) || !(partedRmsDb <= MAX_PARITY_RMS_DB)) {
    fail(
      `the export stands ${partedPeakDb}dBFS at its loudest and ${partedRmsDb}dBFS in energy off ` +
        `a render of the same commands, past ${MAX_PARITY_PEAK_DB} and ${MAX_PARITY_RMS_DB}`,
      run,
    );
  }

  // The rate is measured, never shipped: a render past one re-arm reports before it is done.
  if (!(run.rate > 0)) fail(`an export rendered ${EXPORT_SECS}s and measured no rate`, run.rate);
  const [firstPace] = run.paced;
  const lastPace = run.paced.at(-1);
  if (
    run.paced.length < 2 ||
    firstPace.renderedSecs !== AUTOMATION_REARM_SECS ||
    !(lastPace.renderedSecs >= PACED_SECS) ||
    !(lastPace.wallSecs >= firstPace.wallSecs) ||
    run.paced.some((at) => at.totalSecs < PACED_SECS)
  ) {
    fail(`a ${PACED_SECS}s render did not report its own clock against the wall clock`, run.paced);
  }

  if (run.cold.warmSecs !== 0 || run.cold.clamped || run.fadedWarm !== 0) {
    fail("a lookback past the start of the performance warmed anyway", run.cold);
  }
  if (!(run.settleAt > SETTLE_ASK_SECS)) {
    fail(`the performance was ${run.settleAt}s old when the warmed take was asked for`, run);
  }
  const rate = run.warmedFingerprint.sampleRate;
  const warmedFrames = Math.round(run.warmed.warmSecs * rate);
  if (warmedFrames !== Math.round(SETTLE_SECS * rate) || run.warmed.clamped) {
    fail(
      `a take at the ear warmed ${run.warmed.warmSecs}s, not the ${SETTLE_SECS}s it settles in`,
      run,
    );
  }
  if (!(run.refused.warmSecs >= run.refusedAt) || run.refused.clamped) {
    fail(`a session holding a lane warmed ${run.refused.warmSecs}s of ${run.refusedAt}s`, run);
  }
  if (run.warmedFingerprint.frames !== run.exported.frames) {
    fail("a warmed take is longer than a cold one: a warm-up is dropped, not kept", run);
  }
  const warmedPeak = Math.max(...run.warmedFingerprint.peakDb);
  if (!(warmedPeak > AUDIBLE_PEAK_DB)) fail(`a warmed take peaked at ${warmedPeak}dB`, run);
  const twice = compareFingerprints(run.mirror, run.warmedFingerprint);
  if (twice.length > 0) fail("the same commands warmed twice did not sound the same", twice);
  const from = run.warmed.warmSecs / WINDOW_SECS;
  if (Math.abs(from - Math.round(from)) > 1e-9) {
    fail(`a warm-up of ${run.warmed.warmSecs}s is not whole ${WINDOW_SECS}s windows`, run.warmed);
  }
  const windows = Math.round(EXPORT_SECS / WINDOW_SECS);
  const shared = run.whole.slice(Math.round(from), Math.round(from) + windows);
  const rms = run.warmedFingerprint.rmsDb;
  if (rms.length !== windows || shared.length !== windows) {
    fail(`a ${EXPORT_SECS}s take is ${rms.length} windows of the ${run.whole.length}`, run);
  }
  const worst = Math.max(...rms.map((db, at) => Math.abs(db - shared[at])));
  if (!(worst <= TOLERANCE_DB)) {
    fail(`a warmed take parts from the same window of a longer render by ${worst}dB`, {
      take: rms,
      shared,
    });
  }

  const plain = run.exported.rmsDb;
  const faded = run.faded.rmsDb;
  const middle = Math.floor(plain.length / 2);
  const first = plain[0] - faded[0];
  const last = plain.at(-1) - faded.at(-1);
  if (!(first >= FADE_DROP_DB) || !(last >= FADE_DROP_DB)) {
    fail(`a ${EXPORT_FADE_SECS}s fade dropped ${first}dB in and ${last}dB out`, { plain, faded });
  }
  if (plain[middle] !== faded[middle])
    fail("a fade at the ends changed the middle", { plain, faded });
  report(
    `a ${EXPORT_SECS}s export of a stopped session landed ${run.name}, peaked at ` +
      `${peak.toFixed(1)}dB and parted from a render of its own commands by ${partedPeakDb}dBFS ` +
      `at one sample and ${partedRmsDb}dBFS in energy; a ${EXPORT_FADE_SECS}s fade took ` +
      `${first.toFixed(1)}dB off the head and ${last.toFixed(1)}dB off the tail; a take at the ear ` +
      `of a ${run.settleAt.toFixed(1)}s performance warmed the ${warmedFrames} frames it settles ` +
      `in (a lane refused that and warmed ${run.refused.warmSecs.toFixed(1)}s), fingerprinted the ` +
      `same twice and stood ${worst.toFixed(2)}dB off a longer render; and a ${PACED_SECS}s ` +
      `render reported ${run.paced.length} times, the first at ${firstPace.renderedSecs}s`,
  );
};

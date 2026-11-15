/**
 * @role The browser half of the smoke: the scenarios that ride a page in order, split into lanes
 *   that run at once, each on a page of its own. The page itself is opened by ./page.js.
 */
import { AudioDeviceGone, audioDeviceGone, stoppedByDevice } from "./audioDevice.js";
import { exportAudioFile, SETTLE_ASK_SECS } from "./exportAudio.js";
import { exportReleasesSamples } from "./exportRelease.js";
import { inLane } from "./harness.js";
import { leaks } from "./leaks.js";
import { openPage } from "./page.js";
import { exportParity } from "./parity.js";
import { reload } from "./reload.js";
import { renderLanes } from "./renderLanes.js";
import { renderMaster } from "./renderMaster.js";
import { renderReports } from "./renderReports.js";
import { renderSources } from "./renderSources.js";
import { renderTone } from "./renderTone.js";
import { save } from "./save.js";

/**
 * The lanes, and the whole of the browser half. Each is one page of its own, and they run at once:
 * none of this is CPU-bound, so a lane costs a Chromium and no wall clock beside the others.
 *
 * Order matters within a lane: what one scenario leaves on the page is what the next one reads.
 * A lane never inherits page state from another lane. It says what its page must already hold in
 * its own `prelude`, through `window.base` alone: there are no screens to click.
 */
const LANES = [
  {
    /** The renders and exports, each against the session the shared opening leaves. */
    name: "renders",
    /**
     * The instrument's clock past `SETTLE_ASK_SECS`: ./exportAudio.js asks for a take at the ear
     * with the whole performance behind it, and asserts the export shortened that to what the
     * session settles in, which a performance no older than its settle cannot show.
     */
    prelude: async ({ page }) => {
      await page.waitForFunction((ask) => window.base.stats().at > ask, SETTLE_ASK_SECS);
    },
    scenarios: [
      exportParity,
      exportAudioFile,
      exportReleasesSamples,
      renderSources,
      renderTone,
      renderMaster,
      renderLanes,
      renderReports,
    ],
  },
  {
    /**
     * The storage path: a session saved, the same origin reloaded and restored, and then what a
     * removed source leaves in the heap. It is the one lane with a reload in it.
     */
    name: "storage",
    /**
     * Something to store in every durable field a source has: on the opening's source `a`, a
     * value, a mute, a lane, and a bypassed trim holding a lane of its own; and a second source,
     * active, playing a tone.
     */
    prelude: async ({ page }) => {
      await page.evaluate(() => {
        const lane = [
          { at: 0, value: 0.2 },
          { at: 1, value: 0.8 },
        ];
        const base = window.base;
        base.send({ t: "param.set", source: "a", param: "source.gain", value: 0.4 });
        base.send({ t: "source.mute", source: "a", muted: true });
        base.send({ t: "automation.set", source: "a", param: "source.gain", points: lane });
        base.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
        base.send({
          t: "automation.set",
          source: "a",
          instance: "t",
          param: "trim.gain",
          points: lane,
        });
        base.send({ t: "effect.bypass", source: "a", instance: "t", bypassed: true });
        base.send({ t: "source.add", source: "b", name: "B" });
        base.send({ t: "source.load", source: "b", ref: { gen: "sine" } });
        base.send({ t: "source.activate", source: "b" });
      });
      await page.waitForFunction(() => window.base.probe().sources.b?.duration > 0);
    },
    scenarios: [save, reload, leaks],
  },
];

/**
 * A failed assertion prints everything it had (0013). A Playwright timeout says only that time
 * passed, so every failure here comes back through this, carrying the ring and the probe at the
 * moment it gave up beside whatever evidence the scenario attached.
 */
const reported = new WeakSet();
const reportPageFailure = async (page, what, error) => {
  if (reported.has(error)) return;
  reported.add(error);
  const evidence = await page
    .evaluate(() => ({
      probe: "base" in window ? window.base.probe() : null,
      // The tail is what a wait was watching for; the whole ring is mostly the opening.
      ring: "base" in window ? window.base.ring().slice(-25) : null,
    }))
    .catch((problem) => ({ unreadable: String(problem) }));
  const where = (error.stack ?? "").split("\n").find((line) => line.includes("scripts/smoke"));
  console.error(`smoke: ${what}: ${String(error.message ?? error).split("\n")[0]}`);
  if (where !== undefined) console.error(` ${where.trim()}`);
  if (error.evidence !== undefined) console.error(`  evidence: ${JSON.stringify(error.evidence)}`);
  console.error(`  page: ${JSON.stringify(evidence)}`);
};

/**
 * The opening every lane shares, through the facade: real file bytes ingested and loaded onto
 * source `a`, the blob every later scenario that stores or exports measures against. Answers its
 * id.
 */
const openWithBlob = async (page, wav) => {
  const kept = await page.evaluate(async (bytes) => {
    const file = new File([new Uint8Array(bytes)], "generated.wav", { type: "audio/wav" });
    const id = await window.base.ingest(file);
    window.base.send({ t: "source.add", source: "a", name: "A" });
    window.base.send({ t: "source.load", source: "a", ref: { blobId: id } });
    return id;
  }, wav);
  await page.waitForFunction(() => window.base.probe().sources.a?.duration > 0);
  return kept;
};

/**
 * One lane: its own page, the shared opening, its prelude, then its scenarios in order. A failure
 * is returned rather than thrown, because the other lanes have assertions in flight; the caller
 * raises once all of them are in.
 */
const runLane = async (root, lane) => {
  const session = await openPage(root);
  const { page, url, wav, deviceLost } = session;
  const claims = [];
  try {
    // Before a lane plays anything: if the machine's clock has stopped under it, every wait below
    // is a wait on a clock that is not moving, and the first failure would read as the change's.
    const stopped = await stoppedByDevice(page, deviceLost);
    if (stopped !== null) throw new AudioDeviceGone(audioDeviceGone(stopped));
    const state = { kept: await openWithBlob(page, wav) };
    const context = { page, url, root, state, wav, reportPageFailure };
    await inLane(claims, async () => {
      if (lane.prelude !== undefined) await lane.prelude(context);
      for (const scenario of lane.scenarios) {
        await scenario(context);
      }
    });
  } catch (error) {
    // The device can go away mid-lane too, and then whatever the lane stopped on is the machine
    // wearing the costume of a defect: say the one true thing and print no page.
    if (error instanceof AudioDeviceGone) return { claims, error };
    const stoppedAt = await stoppedByDevice(page, deviceLost);
    if (stoppedAt !== null) {
      return { claims, error: new AudioDeviceGone(audioDeviceGone(stoppedAt)) };
    }
    await reportPageFailure(page, `the ${lane.name} lane failed`, error);
    return { claims, error };
  } finally {
    await session.close();
  }
  return { claims };
};

/**
 * Every lane at once, and their claims in lane order once all are in. It fails if any lane did:
 * the machine first, whichever lane held it, then the first lane's own failure, each already
 * printed beside its page.
 */
export const browserSmoke = async (root) => {
  const lanes = await Promise.all(LANES.map((lane) => runLane(root, lane)));
  const failed =
    lanes.find((lane) => lane.error instanceof AudioDeviceGone) ??
    lanes.find((lane) => lane.error !== undefined);
  if (failed !== undefined) throw failed.error;
  return lanes.flatMap((lane) => lane.claims);
};

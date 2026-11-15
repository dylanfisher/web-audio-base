/**
 * @role What a source leaves in the heap after it has been added, played, removed, brought back by
 *   an undo and removed again by a redo.
 */
import { fail, liveCount, report } from "./harness.js";

/** How many rounds: enough that a per-round leak is unmistakable, few enough to be free. */
const CYCLES = 5;
/**
 * How many collect-and-count rounds a release gets. A Web Audio node's wrapper is let go by the
 * browser's audio graph, not by the heap alone, so its drop can trail a `source.remove` by a block
 * or two; each round is a round trip to the page, which gives it that time. Only a real leak uses
 * them all, and only when it is already failing.
 */
const COLLECT_ROUNDS = 50;

/**
 * The prototypes one source's voice puts in the heap (src/audio/source.ts, chain.ts): its reporter
 * worklet node, its buffer source and its meter. Counting instances of these counts what a removed
 * source left behind, without the engine exposing a handle that exists only for this test.
 */
const PROTOTYPES = [
  ["reporter", "AudioWorkletNode.prototype"],
  ["buffer source", "AudioBufferSourceNode.prototype"],
  ["meter", "AnalyserNode.prototype"],
];

const liveNodes = async (cdp) => {
  const counts = {};
  for (const [name, expression] of PROTOTYPES) counts[name] = await liveCount(cdp, expression);
  return counts;
};

/** Whether everything the cycles built has gone again. */
const released = (before, after) => PROTOTYPES.every(([name]) => after[name] <= before[name]);

/**
 * Every disposal path is written to release, and a leaked node is invisible to every other
 * assertion: the fingerprint matches, the probe agrees, the ring is gapless. So add a source,
 * load it, give it a trim, play it, remove it, undo the remove and redo it, five times, and ask
 * the heap what is left.
 * `AudioBuffer` is not counted: the decode cache holds buffers on purpose.
 */
export const leaks = async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("HeapProfiler.collectGarbage");
    const before = await liveNodes(cdp);
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const source = `leak-${cycle}`;
      await page.evaluate((id) => {
        window.base.send({ t: "source.add", source: id, name: id });
        window.base.send({ t: "source.load", source: id, ref: { gen: "sine" } });
        window.base.send({ t: "effect.add", source: id, id: "t", effect: "trim" });
        window.base.send({ t: "source.play", source: id });
      }, source);
      await page.waitForFunction((id) => window.base.probe().sources[id].playing, source);
      await page.evaluate((id) => {
        window.base.send({ t: "source.remove", source: id });
      }, source);
      await page.waitForFunction((id) => !(id in window.base.probe().sources), source);
      // And back through history: an undo restores the removed source onto a graph rebuilt for
      // the checkpoint, and the redo removes it again, so a voice a restore replaces or builds is
      // counted too (0010).
      await page.evaluate(() => {
        window.base.send({ t: "history.undo" });
      });
      await page.waitForFunction((id) => window.base.probe().sources[id]?.duration > 0, source);
      await page.evaluate(() => {
        window.base.send({ t: "history.redo" });
      });
      await page.waitForFunction((id) => !(id in window.base.probe().sources), source);
    }

    let after = null;
    for (let round = 0; round < COLLECT_ROUNDS; round += 1) {
      await cdp.send("HeapProfiler.collectGarbage");
      after = await liveNodes(cdp);
      if (released(before, after)) break;
    }
    const leaked = PROTOTYPES.filter(([name]) => after[name] > before[name]);
    if (leaked.length > 0) {
      fail(
        `${CYCLES} source add, play, remove, undo and redo cycles left ` +
          `${leaked.map(([name]) => `${after[name] - before[name]} ${name}`).join(" and ")} nodes alive`,
        { before, after, cycles: CYCLES },
      );
    }
    report(
      `${CYCLES} source add, play, remove, undo and redo cycles left no node alive in the heap (` +
        `${PROTOTYPES.map(([name]) => `${name} ${before[name]}→${after[name]}`).join(", ")})`,
    );
  } finally {
    await cdp.detach();
  }
};

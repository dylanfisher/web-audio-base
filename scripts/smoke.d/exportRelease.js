/**
 * @role What an export leaves in the heap once the file has left: its rendered samples handed
 *   back, its encoded bytes let go, and next to nothing of the host it rendered on (0015).
 * @instead What the file itself is → ./exportAudio.js, which runs before this one on the same
 *   page and which this one's bound depends on having run (MAX_RESIDUE_MB).
 */
import { fail, report } from "./harness.js";

/**
 * How long the release scenario renders: long enough that its stereo float samples are megabytes
 * rather than noise in the number reported, short enough that the gate does not wait on it.
 */
const RELEASE_SECS = 20;

/**
 * How many megabytes of array backing store an export may leave behind: the one byte bound the gate
 * holds, allowed by 0017 because a leak here is megabytes. Not zero, because the page collects
 * between the two reads and a fraction either way is the page being a page. The claim
 * prints the real number every time, so the day it creeps up is visible.
 *
 * Measured on 2026-11-15 in Playwright 1.65.1's Chromium: 0.00 MB, and 0.02 MB with
 * `releaseHost` (src/app/render.ts) taken out. This Chromium collects a render's host once nothing
 * reaches it, so the bound does not watch that release; it catches a render's samples or decodes
 * kept through any other root, which is megabytes here (RELEASE_SOURCE).
 *
 * It depends on this scenario running after the exports above it in its lane: their one-time
 * allocations (the worklet module, the render host's caches) are warm before `before` is read.
 */
const MAX_RESIDUE_MB = 0.25;

/**
 * The source this scenario adds for the length of its export, so the render's own instrument
 * decodes something worth megabytes: a generated tone's float samples, against the bound above.
 * The lane's own imported bytes are a few kilobytes, which no bound on a page could tell from
 * noise.
 */
const RELEASE_SOURCE = "release";

/**
 * An export holds the context's output, the rendered AudioBuffer, the encoded bytes and the File at
 * once. A context that loaded a worklet is kept alive by the browser itself, so a `WeakRef` to its
 * buffer would never clear whatever this code did. What is provable is what costs the megabytes:
 * the buffer's channels are handed back (detached, so `length` is 0 while it still reports its
 * frames), and a `WeakRef` to the encoded bytes clears, because the File took its own copy.
 */
export const exportReleasesSamples = async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("HeapProfiler.enable");
    // Collected twice: the first pass finalizes what the second can then free.
    const collect = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      await cdp.send("HeapProfiler.collectGarbage");
    };
    const backingMb = async () => {
      await collect();
      const { backingStorageSize } = await cdp.send("Runtime.getHeapUsage");
      if (typeof backingStorageSize !== "number") {
        fail("Runtime.getHeapUsage did not report a backing store size");
      }
      return backingStorageSize / (1024 * 1024);
    };
    // Before the first read, so the live engine's own copy of the tone is in both of them.
    await page.evaluate((source) => {
      window.base.send({ t: "source.add", source, name: "Release" });
      window.base.send({ t: "source.load", source, ref: { gen: "sine" } });
    }, RELEASE_SOURCE);
    const before = await backingMb();
    const run = await page.evaluate(async (secs) => {
      const startRendering = OfflineAudioContext.prototype.startRendering;
      const NativeFile = window.File;
      let buffer = null;
      let bytes = null;
      try {
        OfflineAudioContext.prototype.startRendering = async function renderAndHold(...args) {
          buffer = await startRendering.apply(this, args);
          return buffer;
        };
        window.File = function HoldBytes(parts, name, options) {
          bytes = new WeakRef(parts[0].buffer);
          return new NativeFile(parts, name, options);
        };
        window.File.prototype = NativeFile.prototype;
        const { file } = await window.base.exportAudio({
          name: "Release",
          secs,
          backSecs: window.base.stats().at + 1,
          fromStart: false,
          fadeInSecs: 0,
          fadeOutSecs: 0,
        });
        return {
          fileBytes: file.size,
          frames: buffer.length,
          channels: buffer.numberOfChannels,
          held: buffer.getChannelData(0).length,
        };
      } finally {
        OfflineAudioContext.prototype.startRendering = startRendering;
        window.File = NativeFile;
        buffer = null;
        window.exportedBytes = bytes;
      }
    }, RELEASE_SECS);

    if (run.held !== 0) {
      fail(`a ${RELEASE_SECS}s export left its rendered frames in the heap`, run);
    }
    await collect();
    const cleared = await page.evaluate(() => window.exportedBytes.deref() === undefined);
    if (!cleared) fail(`the ${run.fileBytes} encoded bytes are alive after the File copied them`);
    const after = await backingMb();
    const residue = after - before;
    if (residue > MAX_RESIDUE_MB) {
      fail(
        `a ${RELEASE_SECS}s export left ${residue.toFixed(2)}MB of array backing store behind, ` +
          `over the ${MAX_RESIDUE_MB}MB it may keep`,
        { before, after, residue, frames: run.frames, fileBytes: run.fileBytes },
      );
    }
    report(
      `a ${RELEASE_SECS}s export handed back all ${run.frames} frames of its ${run.channels} ` +
        `rendered channels and let go of its ${run.fileBytes} encoded bytes, leaving ` +
        `${residue.toFixed(2)}MB of array backing store, under the ${MAX_RESIDUE_MB}MB it may`,
    );
  } finally {
    await page.evaluate((source) => {
      delete window.exportedBytes;
      window.base.send({ t: "source.remove", source });
    }, RELEASE_SOURCE);
    await cdp.detach();
  }
};

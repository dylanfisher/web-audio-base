/**
 * @role One preview server, one Chromium, one page with the instrument attached: the setup the
 *   smoke's browser half needs, owned here so nothing has a second copy of it.
 */
import { chromium } from "playwright";

import { encodeWav } from "../../src/lib/wav.ts";
import { watchAudioDevice } from "./audioDevice.js";
import { WAIT_MS } from "./harness.js";

/**
 * The rate of the file every lane's opening ingests. Any rate a browser decodes would do: the
 * instrument resamples a blob to its context, and nothing measures this file at its own rate.
 */
const OPENING_WAV_RATE = 48_000;

/**
 * Opens the preview build (built already, by ./scripts/smoke) in a real headless Chromium and
 * waits for `window.base` to attach and hydrate. What the instrument holds is the caller's
 * business. A new browser is a new profile, so the page's IndexedDB starts empty and `ready`
 * restores nothing. `close()` is the whole teardown.
 */
export const openPage = async (root) => {
  const vite = await import("vite");
  // Vite's preview server registers a stdin "end" listener that closes it; the smoke pipes stdin
  // to its drive subprocesses, so the listeners this call added are taken off again.
  const priorEndListeners = new Set(process.stdin.listeners("end"));
  const server = await vite.preview({ root, preview: { port: 0 }, logLevel: "warn" });
  for (const listener of process.stdin.listeners("end")) {
    if (!priorEndListeners.has(listener)) process.stdin.off("end", listener);
  }
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview has no URL");
  const browser = await chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(WAIT_MS);
  // Before navigation: Chromium reports a lost output device as the app creates its context.
  const deviceLost = watchAudioDevice(page);
  await page.addInitScript(() => {
    // The flag's name is the app's (src/main.tsx), so its underscores are fixed.
    // oxlint-disable-next-line no-underscore-dangle
    window.__BASE_DRIVE__ = true;
  });
  // A small generated mono WAV: real file bytes, with no fixture and no codec dependency.
  const samples = Float32Array.from(
    { length: OPENING_WAV_RATE / 10 },
    (_, index) => Math.sin((index * Math.PI * 2 * 440) / OPENING_WAV_RATE) * 0.25,
  );
  const wav = [...encodeWav([samples], OPENING_WAV_RATE)];

  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => "base" in window);
  await page.evaluate(() => window.base.ready);

  return {
    page,
    url,
    wav,
    deviceLost,
    close: async () => {
      await browser.close();
      await server.close();
    },
  };
};

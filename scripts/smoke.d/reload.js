/**
 * @role The same origin reloaded: the session comes back by itself, stopped and whole, plays, and
 *   the next save collects the bytes the last run ingested and never named (0011).
 */
import { fail, report } from "./harness.js";

export const reload = async ({ page, state }) => {
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => "base" in window);
  await page.evaluate(() => window.base.ready);
  const restored = await page.evaluate(
    async ({ unnamed, kept }) => {
      const base = window.base;
      const once = (label, test) =>
        new Promise((resolve, reject) => {
          let off = () => {};
          const timeout = setTimeout(() => {
            off();
            reject(new Error(`timed out waiting for ${label}`));
          }, 5_000);
          off = base.on((event) => {
            if (!test(event)) return;
            off();
            clearTimeout(timeout);
            resolve(event);
          });
        });
      const request = (made) =>
        new Promise((resolve, reject) => {
          made.addEventListener(
            "success",
            () => {
              resolve(made.result);
            },
            { once: true },
          );
          made.addEventListener(
            "error",
            () => {
              reject(made.error);
            },
            { once: true },
          );
        });
      const probe = base.probe();
      const ring = base.ring();
      const started = once("the restored source's start", (e) => e.t === "source.started");
      base.send({ t: "source.play", source: "a" });
      await started;
      base.send({ t: "source.stop", source: "a" });
      const saved = once("session.saved", (e) => e.t === "session.saved" && e.reason === "manual");
      base.send({ t: "session.save" });
      await saved;
      const database = await request(indexedDB.open("web-audio-base"));
      const read = (key) => request(database.transaction("blobs").objectStore("blobs").get(key));
      const collected = (await read(unnamed)) === undefined;
      const keptStored = (await read(kept)) !== undefined;
      database.close();
      return {
        probe,
        restoredEvent: ring.some((event) => event.t === "session.restored"),
        discarded: ring.filter((event) => event.t === "session.discarded"),
        gapless: ring.every((event, index) => event.seq === index),
        collected,
        keptStored,
      };
    },
    { unnamed: state.unnamed, kept: state.kept },
  );

  const a = restored.probe.sources.a;
  if (
    a?.source?.blobId !== state.kept ||
    !(a.duration > 0) ||
    a.playing !== false ||
    a.params["source.gain"] !== 0.4 ||
    a.muted !== true ||
    !(a.automation["source.gain"]?.length > 1) ||
    a.effects.map((entry) => `${entry.id}:${entry.bypassed}`).join(",") !== "t:true" ||
    !(a.effects[0].automation["trim.gain"]?.length > 1)
  ) {
    fail("the restored source is not the one that was saved", a);
  }
  if (restored.probe.activeSource !== "b") fail("the active source was not restored", restored);
  if (!restored.restoredEvent) fail("hydration did not say session.restored", restored);
  if (restored.discarded.length > 0) fail("the stored session was discarded", restored.discarded);
  if (!restored.gapless) fail("the restored log has a seq gap", restored);
  if (!restored.collected || !restored.keptStored) {
    fail("the first save after a reload did not collect the never-named bytes alone", restored);
  }
  report(
    "a reload restored the session stopped and whole, played it, and its first save collected " +
      "the bytes the last run ingested and never named, keeping the ones it names",
  );
};

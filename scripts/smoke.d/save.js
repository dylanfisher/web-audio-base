/**
 * @role The storage path: the session saved as one record of this build's shape, the bytes it
 *   names stored unchanged, bytes ingested and not yet named kept through the save, and a load of
 *   bytes nobody stored refused with the source left as it was (0009, 0011).
 */
import { fail, report } from "./harness.js";

/** A blob id no ingest ever answered, which a load must refuse rather than half-land. */
const NEVER_STORED = "never-stored";

export const save = async ({ page, state, wav }) => {
  const saved = await page.evaluate(
    async ({ bytes, kept, missing }) => {
      const base = window.base;
      // A wait on the log with a guard, so a save that never lands fails by name.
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
      const unnamed = await base.ingest(
        new File([new Uint8Array(bytes)], "unnamed.wav", { type: "audio/wav" }),
      );
      const done = once("session.saved", (e) => e.t === "session.saved" && e.reason === "manual");
      base.send({ t: "session.save" });
      await done;

      const database = await request(indexedDB.open("web-audio-base"));
      const read = (store, key) => request(database.transaction(store).objectStore(store).get(key));
      const stored = await read("blobs", kept);
      const sessions = await request(
        database.transaction("sessions").objectStore("sessions").count(),
      );
      const session = await read("sessions", "current");
      const unnamedStored = (await read("blobs", unnamed)) !== undefined;
      database.close();

      const refused = once(
        "the refused load",
        (e) => e.t === "error" && e.detail.includes(missing),
      );
      base.send({ t: "source.load", source: "a", ref: { blobId: missing } });
      await refused;
      return {
        unnamed,
        unnamedStored,
        storedBytes: [...new Uint8Array(await stored.arrayBuffer())],
        sessions,
        session,
        probe: base.probe(),
      };
    },
    { bytes: wav, kept: state.kept, missing: NEVER_STORED },
  );

  const { session } = saved;
  if (
    saved.storedBytes.length !== wav.length ||
    saved.storedBytes.some((byte, index) => byte !== wav[index])
  ) {
    fail("the imported bytes were not stored unchanged", { stored: saved.storedBytes.length });
  }
  // Bytes this run ingested that no session names yet survive the save, so an ingest outlives an
  // autosave before its load (0011).
  if (!saved.unnamedStored)
    fail("a save collected bytes ingested this run and not yet named", saved);
  const a = session?.sources.a;
  if (
    saved.sessions !== 1 ||
    "version" in session ||
    session.activeSource !== "b" ||
    session.sourceList.map((entry) => entry.id).join(",") !== "a,b" ||
    a.source?.blobId !== state.kept ||
    a.params["source.gain"] !== 0.4 ||
    a.muted !== true ||
    !(a.automation["source.gain"]?.length > 1) ||
    a.effects.map((entry) => `${entry.id}:${entry.effect}:${entry.bypassed}`).join(",") !==
      "t:trim:true" ||
    !(a.effects[0].automation["trim.gain"]?.length > 1)
  ) {
    fail("the stored session is not the one session this build saved", saved);
  }
  // What only the live store holds is left out of what is stored (0009).
  if ("playing" in a || "duration" in a || "paused" in a) {
    fail("the stored session holds live state", a);
  }
  if (saved.probe.sources.a.source?.blobId !== state.kept) {
    fail("a refused load changed the source it was refused for", saved.probe.sources.a);
  }
  state.unnamed = saved.unnamed;
  report(
    "a save stored one session of this build's shape and the imported bytes unchanged, kept the " +
      "bytes ingested and not yet named, and a load of bytes nobody stored was refused whole",
  );
};

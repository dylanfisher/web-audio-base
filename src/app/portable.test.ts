/**
 * A portable session through the facade: the archive it exports, what it refuses to import, and
 * the live state an import leaves alone when it fails (0012).
 */
import { describe, expect, it } from "vitest";

import { createSessionArchive } from "@/lib/sessionArchive";
import { sessionSnapshot } from "@/state/session";
import { activateSource, addSource, createSessionStore, patchSource } from "@/state/store";

import type { Command } from "./commands";
import { manualClock } from "./clock";
import { createInstrument } from "./facade";
import { blobEngine, repositoryDouble, turns } from "./persistenceDouble";

/** A session of two sources, the second active and gained down, on no stored bytes. */
const twoSources = () => {
  const store = createSessionStore();
  addSource(store, "a", "A");
  addSource(store, "b", "B");
  activateSource(store, "b");
  patchSource(store, "b", { params: { "source.gain": 0.4 } });
  return sessionSnapshot(store.getState());
};

/** An instrument on a fresh repository, ready, with source `a` gained to 0.25. */
async function live(engine = blobEngine()) {
  const repository = repositoryDouble();
  repository.bytes.set("old", new Blob([Uint8Array.of(7)]));
  const instrument = createInstrument(manualClock(), () => engine, { repository });
  await instrument.ready;
  instrument.send({ t: "source.add", source: "a", name: "A" });
  instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.25 });
  return { repository, instrument, before: sessionSnapshot(instrument.probe()) };
}

// Each case keeps both sides of one round trip visible, from export to what the import left.
// oxlint-disable-next-line max-lines-per-function
describe("a portable session", () => {
  it("exports exactly the bytes it names, and imports as the same session elsewhere", async () => {
    const sourceRepository = repositoryDouble();
    const from = createInstrument(manualClock(), () => blobEngine(), {
      repository: sourceRepository,
    });
    await from.ready;
    const bytes = Uint8Array.of(0, 1, 2, 255);
    const blobId = await from.ingest(new File([bytes], "source.wav"));
    // Bytes nothing names travel nowhere.
    await from.ingest(new File([Uint8Array.of(9)], "stray.wav"));
    from.send({ t: "source.add", source: "a", name: "A" });
    from.send({ t: "source.load", source: "a", ref: { blobId } });
    from.send({ t: "param.set", source: "a", param: "source.gain", value: 0.4 });
    from.send({ t: "effect.add", source: null, id: "m", effect: "trim" });
    from.send({ t: "source.add", source: "b", name: "B" });
    from.send({ t: "source.activate", source: "b" });
    await turns();
    const expected = sessionSnapshot(from.probe());
    const file = await from.exportSession("take.wab");
    expect(file.name).toBe("take.wab");

    const freshRepository = repositoryDouble();
    const fresh = createInstrument(manualClock(), () => blobEngine(), {
      repository: freshRepository,
    });
    await fresh.ready;
    fresh.send({ t: "source.add", source: "z", name: "Z" });
    const handle = await fresh.ingestSession(file);
    // The handle is JSON, so a command file can carry it.
    expect(JSON.parse(JSON.stringify(handle))).toEqual(handle);
    fresh.send({ t: "session.import", archive: handle });
    await turns();

    expect(sessionSnapshot(fresh.probe())).toEqual(expected);
    expect(fresh.probe().sources.a?.duration).toBeGreaterThan(0);
    expect([...freshRepository.bytes.keys()]).toEqual([blobId]);
    const carried = freshRepository.bytes.get(blobId);
    if (carried === undefined) throw new Error("the import stored no bytes");
    expect(new Uint8Array(await carried.arrayBuffer())).toEqual(bytes);
    expect(fresh.ring().at(-1)).toMatchObject({ t: "session.imported" });
    // An import is a new root: there is nothing before it to undo to.
    expect(fresh.history.getState()).toEqual({ canUndo: false, canRedo: false });
  });

  it("refuses an archive whose session is not this build's shape, before anything changes", async () => {
    const { instrument, before } = await live();
    const archive = createSessionArchive({ ...twoSources(), version: 2 }, new Map());
    await expect(instrument.ingestSession(new File([archive], "old.wab"))).rejects.toThrow(
      /version/u,
    );
    expect(sessionSnapshot(instrument.probe())).toEqual(before);
  });

  it("waits for hydration, so the later session is the one that stays", async () => {
    let finish: ((stored: unknown) => void) | undefined;
    const repository = repositoryDouble();
    repository.load = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const instrument = createInstrument(manualClock(), () => blobEngine(), { repository });
    const imported = twoSources();
    const handle = await instrument.ingestSession(
      new File([createSessionArchive(imported, new Map())], "startup.wab"),
    );
    instrument.send({ t: "session.import", archive: handle });
    await turns();
    expect(repository.saves).toEqual([]);

    const stored = createSessionStore();
    addSource(stored, "s", "Stored");
    finish?.(sessionSnapshot(stored.getState()));
    await instrument.ready;
    await turns();
    expect(sessionSnapshot(instrument.probe())).toEqual(imported);
    expect(repository.saves).toEqual([imported]);
    expect(
      instrument
        .ring()
        .map((event) => event.t)
        .slice(-2),
    ).toEqual(["session.restored", "session.imported"]);
  });

  it("refuses a handle carrying anything beside its id", async () => {
    const { repository, instrument, before } = await live();
    const handle = await instrument.ingestSession(
      new File([createSessionArchive(twoSources(), new Map())], "strict.wab"),
    );
    const forged: unknown = {
      t: "session.import",
      archive: { ...handle, file: new File([], "raw") },
    };
    // The untyped wire is the behavior under test.
    // oxlint-disable-next-line no-unsafe-type-assertion
    instrument.send(forged as Command);
    await turns();
    expect(sessionSnapshot(instrument.probe())).toEqual(before);
    expect(repository.saves).toEqual([]);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "error",
      detail: expect.stringMatching(/not a valid handle/u) as unknown,
    });
  });

  it("leaves the live session and its bytes alone when the graph cannot be prepared", async () => {
    const { repository, instrument, before } = await live(
      blobEngine({ prepareRestore: () => Promise.reject(new Error("decode failed")) }),
    );
    const handle = await instrument.ingestSession(
      new File([createSessionArchive(twoSources(), new Map())], "bad.wab"),
    );
    instrument.send({ t: "session.import", archive: handle });
    await turns();
    expect(sessionSnapshot(instrument.probe())).toEqual(before);
    expect([...repository.bytes.keys()]).toEqual(["old"]);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "error",
      detail: "session.import: Error: decode failed",
    });
  });

  it("lands nowhere when a later edit overtakes it, and says so", async () => {
    let release: (() => void) | undefined;
    let discarded = false;
    const { instrument } = await live(
      blobEngine({
        prepareRestore: () =>
          new Promise((resolve) => {
            release = () => {
              resolve({
                durations: { a: 0, b: 0 },
                commit: () => {},
                discard: () => {
                  discarded = true;
                },
              });
            };
          }),
      }),
    );
    const handle = await instrument.ingestSession(
      new File([createSessionArchive(twoSources(), new Map())], "late.wab"),
    );
    instrument.send({ t: "session.import", archive: handle });
    await turns();
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.75 });
    release?.();
    await turns();
    expect(instrument.probe().sources.a?.params["source.gain"]).toBe(0.75);
    expect(discarded).toBe(true);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "error",
      detail: "session.import: overtaken by a later edit, so it lands nowhere",
    });
  });

  it("discards the prepared graph when the storage swap fails", async () => {
    let committed = false;
    let discarded = false;
    const { repository, instrument, before } = await live(
      blobEngine({
        prepareRestore: () =>
          Promise.resolve({
            durations: { a: 0, b: 0 },
            commit: () => {
              committed = true;
            },
            discard: () => {
              discarded = true;
            },
          }),
      }),
    );
    repository.replace = () => Promise.reject(new Error("transaction aborted"));
    const handle = await instrument.ingestSession(
      new File([createSessionArchive(twoSources(), new Map())], "failed.wab"),
    );
    instrument.send({ t: "session.import", archive: handle });
    await turns();
    expect(sessionSnapshot(instrument.probe())).toEqual(before);
    expect({ committed, discarded }).toEqual({ committed: false, discarded: true });
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "error",
      detail: "session.import: Error: transaction aborted",
    });
  });
});

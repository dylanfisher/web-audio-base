/**
 * The facade's persistence: a blob load read and decoded before it lands, a save that keeps what
 * history can still reach, the autosave, and hydration through the restoration order (0011).
 */
// One case per persistence contract; together, the races between commands stay visible.
// oxlint-disable max-lines
import { afterEach, describe, expect, it, vi } from "vitest";

import { sessionSnapshot, type Session } from "@/state/session";
import { addSource, createSessionStore, patchSource } from "@/state/store";

import { manualClock } from "./clock";
import { silentEngine } from "./engineDouble";
import { createInstrument } from "./facade";
import { AUTOSAVE_DELAY_MS } from "./persistence";
// One over the cap, and it is the doubles every case is driven through.
// oxlint-disable-next-line import/max-dependencies
import { blobEngine, repositoryDouble, turns } from "./persistenceDouble";

/** A stored session holding one source, `a`, on the bytes under `blob`. */
const storedWith = (blob: string): Session => {
  const store = createSessionStore();
  addSource(store, "a", "A");
  patchSource(store, "a", { source: { blobId: blob }, params: { "source.gain": 0.5 } });
  return sessionSnapshot(store.getState());
};

/** An instrument on `engine` over a repository holding nothing, with source `a` added. */
async function persisted(engine = blobEngine()) {
  const repository = repositoryDouble();
  const instrument = createInstrument(manualClock(), () => engine, { repository });
  await instrument.ready;
  instrument.send({ t: "source.add", source: "a", name: "A" });
  return { repository, instrument };
}

const errors = (instrument: ReturnType<typeof createInstrument>) =>
  instrument.ring().flatMap((event) => (event.t === "error" ? [event.detail] : []));

afterEach(() => {
  vi.useRealTimers();
});

// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("a blob load", () => {
  it("lands only once its bytes are read and decoded, and counts as decoding until then", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    repository.bytes.set("one", new Blob(["one"]));
    repository.blob = (id) =>
      new Promise((resolve) => {
        release = () => {
          resolve(repository.bytes.get(id) ?? null);
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "one" } });
    await turns();
    expect(instrument.probe().sources.a).toMatchObject({ source: null, duration: 0 });
    expect(instrument.stats().decoding).toBe(1);

    release?.();
    await turns();
    expect(instrument.probe().sources.a).toMatchObject({ source: { blobId: "one" }, duration: 3 });
    expect(instrument.stats().decoding).toBe(0);
    expect(instrument.ring().at(-1)).toMatchObject({ t: "source.loaded", duration: 3 });
  });

  it("never lets an older decode overwrite a newer load", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    repository.blob = () =>
      new Promise((resolve) => {
        release = () => {
          resolve(new Blob(["late"]));
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "late" } });
    await turns();
    instrument.send({ t: "source.load", source: "a", ref: { gen: "sine" } });
    release?.();
    await turns();
    expect(instrument.probe().sources.a?.source).toEqual({ gen: "sine" });
    expect(errors(instrument)).toEqual([]);
  });

  it("drops a decode still in flight for a source that has been removed", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    repository.blob = () =>
      new Promise((resolve) => {
        release = () => {
          resolve(new Blob(["gone"]));
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "gone" } });
    await turns();
    instrument.send({ t: "source.remove", source: "a" });
    release?.();
    await turns();
    expect(instrument.probe().sourceList).toEqual([]);
    expect(errors(instrument)).toEqual([]);
  });

  it("lands though a group about another source ran while it decoded", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    repository.bytes.set("one", new Blob(["one"]));
    repository.blob = (id) =>
      new Promise((resolve) => {
        release = () => {
          resolve(repository.bytes.get(id) ?? null);
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "one" } });
    await turns();
    instrument.send({
      t: "history.group",
      commands: [{ t: "param.set", source: "b", param: "source.gain", value: 0.5 }],
    });
    await turns();
    release?.();
    await turns();
    expect(instrument.probe().sources.a?.source).toEqual({ blobId: "one" });
  });

  it("lands though another source was duplicated while it decoded", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    repository.bytes.set("one", new Blob(["one"]));
    repository.blob = (id) =>
      new Promise((resolve) => {
        release = () => {
          resolve(repository.bytes.get(id) ?? null);
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "one" } });
    await turns();
    instrument.send({ t: "source.duplicate", source: "b", to: "c", index: 2, name: "C" });
    await turns();
    release?.();
    await turns();
    expect(instrument.probe().sources.a?.source).toEqual({ blobId: "one" });
    expect(instrument.probe().sourceList.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("says why on the log when the bytes are missing, and lands nothing", async () => {
    const { instrument } = await persisted();
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "absent" } });
    await turns();
    expect(instrument.probe().sources.a?.source).toBeNull();
    expect(errors(instrument).at(-1)).toBe("source.load: Error: missing blob: absent");
  });

  it("is refused on the log with no storage, and so are a save and an ingest", async () => {
    const instrument = createInstrument(manualClock(), () => silentEngine());
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "one" } });
    instrument.send({ t: "session.save" });
    expect(errors(instrument)).toEqual([
      "no persistence: source.load cannot retrieve a blob",
      "no persistence: session.save is unavailable",
    ]);
    await expect(instrument.ingest(new File(["x"], "x.wav"))).rejects.toThrow(/no persistence/u);
  });

  it("is taken back by an undo, which reads the earlier bytes back by their id", async () => {
    const restores: string[] = [];
    const engine = blobEngine({
      prepareRestore: async (session, read) => {
        const ref = session.sources.a?.source;
        if (ref !== undefined && ref !== null && "blobId" in ref) {
          restores.push(ref.blobId);
          if ((await read(ref.blobId)) === null) throw new Error(`missing blob: ${ref.blobId}`);
        }
        return { durations: { a: 3 }, commit: () => {}, discard: () => {} };
      },
    });
    const { repository, instrument } = await persisted(engine);
    const first = await instrument.ingest(new File(["one"], "one.wav"));
    const second = await instrument.ingest(new File(["two"], "two.wav"));
    instrument.send({ t: "source.load", source: "a", ref: { blobId: first } });
    await turns();
    instrument.send({ t: "source.load", source: "a", ref: { blobId: second } });
    await turns();
    instrument.send({ t: "history.undo" });
    await turns();
    expect(restores).toEqual([first]);
    expect(instrument.probe().sources.a?.source).toEqual({ blobId: first });
    expect(repository.bytes.has(second)).toBe(true);
  });
});

describe("an ingest", () => {
  it("stores a file the instrument accepts, and refuses one it does not before storage is touched", async () => {
    const { repository, instrument } = await persisted();
    const id = await instrument.ingest(new File(["riff"], "take.wav"));
    expect(repository.bytes.get(id)?.size).toBe(4);
    await expect(instrument.ingest(new File(["text"], "notes.txt"))).rejects.toThrow(/notes\.txt/u);
    expect(repository.bytes.size).toBe(1);
  });

  it("refuses anything that is not a File by saying so, before reading a name off it", async () => {
    const { repository, instrument } = await persisted();
    // A console caller's likeliest slip: a path, which the type does not stop at runtime.
    const path: unknown = "/Users/me/take.wav";
    // oxlint-disable-next-line no-unsafe-type-assertion -- the wrong argument is the case
    await expect(instrument.ingest(path as File)).rejects.toThrow(
      "ingest takes a File, not a string",
    );
    // oxlint-disable-next-line no-unsafe-type-assertion -- the wrong argument is the case
    await expect(instrument.ingestSession(path as File)).rejects.toThrow(
      "ingestSession takes a File, not a string",
    );
    expect(repository.bytes.size).toBe(0);
  });
});

// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("a save", () => {
  it("keeps bytes an ingest stored that no source names yet", async () => {
    const { repository, instrument } = await persisted();
    const id = await instrument.ingest(new File(["riff"], "take.wav"));
    instrument.send({ t: "session.save" });
    await turns();
    expect(repository.kept.at(-1)?.has(id)).toBe(true);
    instrument.send({ t: "source.load", source: "a", ref: { blobId: id } });
    await turns();
    expect(instrument.probe().sources.a?.source).toEqual({ blobId: id });
  });

  it("tries again after a save that failed, rather than counting it as saved", async () => {
    vi.useFakeTimers();
    const { repository, instrument } = await persisted();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const save = repository.save.bind(repository);
    repository.save = () => Promise.reject(new Error("quota"));
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "error",
      detail: "session.save: Error: quota",
    });
    repository.save = save;
    const after = repository.saves.length;
    // A write that moves nothing still starts the timer, which finds the failed edit unsaved.
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(repository.saves).toHaveLength(after + 1);
    expect(repository.saves.at(-1)?.sources.a?.params["source.gain"]).toBe(0.5);
  });

  it("waits for a load in flight, and keeps every blob history can still undo to", async () => {
    let release: (() => void) | undefined;
    const { repository, instrument } = await persisted();
    repository.bytes.set("old", new Blob(["old"]));
    repository.bytes.set("new", new Blob(["new"]));
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "old" } });
    await turns();
    repository.blob = (id) =>
      new Promise((resolve) => {
        release = () => {
          resolve(repository.bytes.get(id) ?? null);
        };
      });
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "new" } });
    instrument.send({ t: "session.save" });
    await turns();
    expect(repository.saves).toEqual([]);

    release?.();
    await turns();
    expect(repository.saves.at(-1)?.sources.a?.source).toEqual({ blobId: "new" });
    // The old bytes are named by no source, but an undo can still reach them.
    expect(repository.kept.at(-1)).toEqual(new Set(["new", "old"]));
    expect(instrument.ring().at(-1)).toMatchObject({ t: "session.saved", reason: "manual" });
  });

  it("autosaves a burst of durable edits once, and nothing for what only the graph moved", async () => {
    vi.useFakeTimers();
    const { repository, instrument } = await persisted(blobEngine());
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    await vi.runAllTimersAsync();
    const after = repository.saves.length;

    for (const value of [0.9, 0.8, 0.7]) {
      instrument.send({ t: "param.set", source: "a", param: "source.gain", value });
    }
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS - 1);
    expect(repository.saves).toHaveLength(after);
    await vi.advanceTimersByTimeAsync(1);
    expect(repository.saves).toHaveLength(after + 1);
    expect(repository.saves.at(-1)?.sources.a?.params["source.gain"]).toBe(0.7);
    expect(instrument.ring().at(-1)).toMatchObject({ t: "session.saved", reason: "autosave" });

    // A transport fact is not durable, so it starts no save.
    instrument.send({ t: "session.rewind" });
    instrument.send({ t: "source.seek", source: "a", position: 0 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(repository.saves).toHaveLength(after + 1);
  });

  it("saves nothing for a burst that nets to nothing", async () => {
    vi.useFakeTimers();
    const { repository, instrument } = await persisted();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const after = repository.saves.length;
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 1 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(repository.saves).toHaveLength(after);
  });

  it("is taken at once by session.save, which replaces the autosave pending", async () => {
    vi.useFakeTimers();
    const { repository, instrument } = await persisted();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const after = repository.saves.length;
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    instrument.send({ t: "session.save" });
    await vi.advanceTimersByTimeAsync(0);
    expect(repository.saves).toHaveLength(after + 1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(repository.saves).toHaveLength(after + 1);
  });

  it("autosaves nothing on an instrument built without it, and still saves when asked", async () => {
    vi.useFakeTimers();
    const repository = repositoryDouble();
    const instrument = createInstrument(manualClock(), () => blobEngine(), {
      repository,
      autosave: false,
    });
    await instrument.ready;
    instrument.send({ t: "source.add", source: "a", name: "A" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(repository.saves).toHaveLength(0);
    instrument.send({ t: "session.save" });
    await vi.advanceTimersByTimeAsync(0);
    expect(repository.saves).toHaveLength(1);
  });
});

describe("a snapshot", () => {
  it("is the session and exactly the bytes it names, once its loads have landed", async () => {
    const { repository, instrument } = await persisted();
    repository.bytes.set("one", new Blob(["one"]));
    repository.bytes.set("other", new Blob(["other"]));
    instrument.send({ t: "source.load", source: "a", ref: { blobId: "one" } });
    const { session, blobs } = await instrument.snapshot();
    expect(session.sources.a?.source).toEqual({ blobId: "one" });
    expect([...blobs.keys()]).toEqual(["one"]);
  });

  it("is refused with no storage to read the bytes from", async () => {
    const instrument = createInstrument(manualClock(), () => silentEngine());
    await expect(instrument.snapshot()).rejects.toThrow(/no persistence/u);
  });
});

// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("hydration", () => {
  it("restores the stored session through the graph, stopped, with nothing to undo", async () => {
    const stored = storedWith("one");
    const repository = repositoryDouble(stored);
    repository.bytes.set("one", new Blob(["one"]));
    const instrument = createInstrument(manualClock(), () => blobEngine(), { repository });
    await instrument.ready;
    expect(sessionSnapshot(instrument.probe())).toEqual(stored);
    expect(instrument.probe().sources.a).toMatchObject({ duration: 3, playing: false });
    expect(instrument.ring().at(-1)).toMatchObject({ t: "session.restored" });
    expect(instrument.history.getState()).toEqual({ canUndo: false, canRedo: false });
    // A restore is not an edit, so it is not saved back.
    expect(repository.saves).toEqual([]);
  });

  it("discards stored data that is not this build's shape, and boots fresh", async () => {
    const repository = repositoryDouble({ ...storedWith("one"), version: 2 });
    const instrument = createInstrument(manualClock(), () => blobEngine(), { repository });
    await instrument.ready;
    expect(instrument.probe().sourceList).toEqual([]);
    const last = instrument.ring().at(-1);
    expect(last?.t).toBe("session.discarded");
    expect(last?.t === "session.discarded" ? last.detail : "").toMatch(/version/u);
    // What was discarded is replaced, so the next boot does not discard it again.
    expect(repository.saves).toEqual([sessionSnapshot(createSessionStore().getState())]);
  });

  it("says so when the store cannot be read, and autosaves nothing over it", async () => {
    vi.useFakeTimers();
    const repository = repositoryDouble();
    repository.load = () => Promise.reject(new Error("blocked"));
    const instrument = createInstrument(manualClock(), () => blobEngine(), { repository });
    await instrument.ready;
    expect(errors(instrument)).toEqual(["hydration: Error: blocked"]);
    instrument.send({ t: "source.add", source: "a", name: "A" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(repository.saves).toEqual([]);
    // A save by hand is the hand's to make.
    instrument.send({ t: "session.save" });
    await vi.advanceTimersByTimeAsync(0);
    expect(repository.saves).toHaveLength(1);
  });

  it("runs a command sent before it is done only once it is", async () => {
    const repository = repositoryDouble(storedWith("one"));
    repository.bytes.set("one", new Blob(["one"]));
    const instrument = createInstrument(manualClock(), () => blobEngine(), { repository });
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.25 });
    await instrument.ready;
    await turns();
    expect(instrument.probe().sources.a?.params["source.gain"]).toBe(0.25);
    expect(errors(instrument)).toEqual([]);
  });
});

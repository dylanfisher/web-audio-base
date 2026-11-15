// One refusal matrix per durable shape (sources, racks, lanes), beside the projection each is
// asserted against (0009).
import { describe, expect, it } from "vitest";

import { effectParamDefaults } from "@/audio/params";

import { sessionBlobIds, sessionSnapshot, validateSession, type SessionEffect } from "./session";
import { activateSource, addSource, createSessionStore, patchRack, patchSource } from "./store";

/** One trim instance at its defaults: the live shape every rack fixture below dresses. */
const trim = (id: string, rest: Partial<SessionEffect> = {}): SessionEffect => ({
  id,
  effect: "trim",
  bypassed: false,
  params: effectParamDefaults("trim"),
  automation: {},
  laneBounds: {},
  ...rest,
});

/** A store holding one source, `a`, which every case below dresses. */
const oneSource = () => {
  const store = createSessionStore();
  addSource(store, "a", "First");
  return store;
};

const POINTS = [
  { at: 0, value: 0.25 },
  { at: 1, value: 0.75 },
];

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("durable session", () => {
  it("round-trips the projection and leaves out what only the live store holds", () => {
    const store = oneSource();
    patchSource(store, "a", {
      source: { blobId: "audio-1" },
      duration: 12.5,
      playing: true,
      paused: 3,
    });
    addSource(store, "b", "Second");
    activateSource(store, "b");

    const durable = sessionSnapshot(store.getState());
    expect(JSON.parse(JSON.stringify(durable))).toEqual(durable);
    expect(durable.sourceList).toEqual([
      { id: "a", name: "First" },
      { id: "b", name: "Second" },
    ]);
    expect(durable.activeSource).toBe("b");
    for (const live of ["duration", "playing", "paused"]) {
      expect(durable.sources.a).not.toHaveProperty(live);
    }
    expect(durable.sources.a?.source).toEqual({ blobId: "audio-1" });
    // The projection is the shape, so the validator takes it back unchanged.
    expect(validateSession(durable)).toBe(durable);
  });

  it("takes a session holding no sources at all", () => {
    const durable = sessionSnapshot(createSessionStore().getState());
    expect(validateSession(durable)).toEqual({
      activeSource: null,
      sourceList: [],
      sources: {},
      master: { effects: [] },
    });
  });

  it("refuses a stray field, a version, a missing param and an effect's param on a source", () => {
    const durable = sessionSnapshot(oneSource().getState());
    const withParams = (params: unknown) => ({
      ...durable,
      sources: { a: { ...durable.sources.a, params } },
    });

    // There is no stored version: a session carrying one is not this build's shape (0009).
    expect(() => validateSession({ ...durable, version: 5 })).toThrow(/expected \[activeSource/u);
    expect(() => validateSession(withParams({}))).toThrow(/expected \[source\.gain\]/u);
    expect(() => validateSession(withParams({ "source.gain": 1, "trim.gain": 1 }))).toThrow(
      /trim\.gain/u,
    );
    expect(() => validateSession(withParams({ "source.gain": 9 }))).toThrow(/outside/u);
    expect(() => validateSession(withParams({ "source.gain": "loud" }))).toThrow(
      /not a finite number/u,
    );
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("source list validation", () => {
  it("holds the list and the keyed map to one shape", () => {
    const durable = sessionSnapshot(oneSource().getState());
    expect(() => validateSession(null)).toThrow(/not an object/u);
    expect(() => validateSession({ ...durable, activeSource: "z" })).toThrow(/not a held source/u);
    expect(() => validateSession({ ...durable, activeSource: null })).toThrow(/sources are held/u);
    expect(() =>
      validateSession({ ...durable, sourceList: [], sources: {}, activeSource: "a" }),
    ).toThrow(/not a held source/u);
    expect(() =>
      validateSession({
        ...durable,
        sourceList: [
          { id: "a", name: "First" },
          { id: "b", name: "Second" },
        ],
      }),
    ).toThrow(/expected \[a, b\]/u);
    expect(() =>
      validateSession({
        ...durable,
        sourceList: [
          { id: "a", name: "First" },
          { id: "a", name: "Again" },
        ],
      }),
    ).toThrow(/repeats a/u);
    expect(() => validateSession({ ...durable, sourceList: [{ id: "a" }] })).toThrow(/has keys/u);
    expect(() => validateSession({ ...durable, sourceList: [{ id: "a", name: "" }] })).toThrow(
      /name/u,
    );
    expect(() => validateSession({ ...durable, sourceList: [{ id: "", name: "x" }] })).toThrow(
      /id/u,
    );
    expect(() =>
      validateSession({
        ...durable,
        sources: { a: { ...durable.sources.a, playing: true } },
      }),
    ).toThrow(/has keys/u);
    expect(() =>
      validateSession({ ...durable, sources: { a: { ...durable.sources.a, muted: "no" } } }),
    ).toThrow(/muted is not a boolean/u);
    expect(() =>
      validateSession({
        ...durable,
        sources: { a: { ...durable.sources.a, source: { gen: "theremin" } } },
      }),
    ).toThrow(/gen is unknown/u);
  });
});

/** The one-source session with its rack replaced by whatever a refusal below is about. */
const withRack = (effects: unknown) => {
  const durable = sessionSnapshot(oneSource().getState());
  return { ...durable, sources: { a: { ...durable.sources.a, effects } } };
};

describe("rack validation", () => {
  it("accepts two instances of one effect, each with its own values and bypass", () => {
    const session = validateSession(
      withRack([trim("t1"), trim("t2", { bypassed: true, params: { "trim.gain": 0.5 } })]),
    );
    expect(
      session.sources.a?.effects.map((entry) => [entry.id, entry.bypassed, entry.params]),
    ).toEqual([
      ["t1", false, { "trim.gain": 1 }],
      ["t2", true, { "trim.gain": 0.5 }],
    ]);
  });

  it("refuses a rack that is not a list of identified, registered, exactly-valued instances", () => {
    expect(() => validateSession(withRack("trim"))).toThrow(/not an array/u);
    expect(() => validateSession(withRack([{ ...trim("t1"), effect: "nope" }]))).toThrow(
      /effect is not registered: nope/u,
    );
    expect(() => validateSession(withRack([trim("t1"), trim("t1")]))).toThrow(/repeats t1/u);
    expect(() => validateSession(withRack([{ ...trim("t1"), id: "" }]))).toThrow(/id/u);
    expect(() => validateSession(withRack([{ ...trim("t1"), params: {} }]))).toThrow(
      /expected \[trim\.gain\]/u,
    );
    expect(() => validateSession(withRack([{ ...trim("t1"), bypassed: 0 }]))).toThrow(
      /bypassed is not a boolean/u,
    );
    const { laneBounds: _dropped, ...withoutBounds } = trim("t1");
    expect(() => validateSession(withRack([withoutBounds]))).toThrow(/has keys/u);
  });

  it("carries the master's rack through the same validator, and nothing beside it", () => {
    const store = createSessionStore();
    patchRack(store, null, [trim("m1")]);
    const durable = sessionSnapshot(store.getState());
    expect(validateSession(durable).master.effects.map(({ id }) => id)).toEqual(["m1"]);
    expect(() =>
      validateSession({ ...durable, master: { effects: [{ ...trim("m1"), effect: "nope" }] } }),
    ).toThrow(/master\.effects\[0\]\.effect is not registered/u);
    expect(() =>
      validateSession({ ...durable, master: { effects: [], params: { "source.gain": 1 } } }),
    ).toThrow(/session\.master has keys/u);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("automation validation", () => {
  it("refuses an unsupported target and a lane that is not normalized", () => {
    const durable = sessionSnapshot(oneSource().getState());
    const withLanes = (automation: unknown) => ({
      ...durable,
      sources: { a: { ...durable.sources.a, automation } },
    });
    expect(() => validateSession(withLanes({ "trim.gain": POINTS }))).toThrow(/unsupported param/u);
    expect(() =>
      validateSession(
        withLanes({
          "source.gain": [
            { at: 1, value: 1 },
            { at: 0, value: 0 },
          ],
        }),
      ),
    ).toThrow(/not normalized/u);
    expect(() => validateSession(withLanes({ "source.gain": [] }))).toThrow(/is empty/u);
    expect(() => validateSession(withLanes({ "source.gain": [{ at: -0, value: 0.5 }] }))).toThrow(
      /not normalized/u,
    );
  });

  it("refuses a lane window with no lane, one out of range, and one running backwards", () => {
    const store = oneSource();
    patchSource(store, "a", {
      automation: { "source.gain": POINTS },
      laneBounds: { "source.gain": { min: 0.25, max: 0.75 } },
    });
    const durable = sessionSnapshot(store.getState());
    expect(validateSession(durable)).toEqual(durable);

    const bent = (laneBounds: unknown, automation: unknown) => () => {
      validateSession({
        ...durable,
        sources: { a: { ...durable.sources.a, automation, laneBounds } },
      });
    };
    const lanes = { "source.gain": POINTS };
    expect(bent({ "source.gain": { min: 0.25, max: 0.75 } }, {})).toThrow(
      /source\.gain has no lane/u,
    );
    expect(bent({ "source.gain": { min: 0.25, max: 9 } }, lanes)).toThrow(/outside \[0, 1.5\]/u);
    expect(bent({ "source.gain": { min: 0.75, max: 0.25 } }, lanes)).toThrow(
      /not an increasing range/u,
    );
    expect(bent({ "source.gain": { min: 0.25 } }, lanes)).toThrow(/has keys/u);
  });

  it("carries an instance's lane and window on the instance, not beside the source's own", () => {
    const store = oneSource();
    patchRack(store, "a", [
      trim("t1", {
        automation: { "trim.gain": POINTS },
        laneBounds: { "trim.gain": { min: 0.5, max: 1.5 } },
      }),
      trim("t2"),
    ]);
    const durable = sessionSnapshot(store.getState());
    expect(durable.sources.a?.automation).toEqual({});
    const [first, second] = durable.sources.a?.effects ?? [];
    expect(first?.automation).toEqual({ "trim.gain": POINTS });
    expect(first?.laneBounds).toEqual({ "trim.gain": { min: 0.5, max: 1.5 } });
    expect(second?.automation).toEqual({});
    expect(validateSession(durable)).toEqual(durable);

    const orphaned = {
      ...durable,
      sources: {
        a: {
          ...durable.sources.a,
          effects: [{ ...first, automation: {} }],
        },
      },
    };
    expect(() => validateSession(orphaned)).toThrow(/trim\.gain has no lane/u);
  });

  it("projects an emptied lane and its window away", () => {
    const store = oneSource();
    patchSource(store, "a", { automation: { "source.gain": [] } });
    expect(sessionSnapshot(store.getState()).sources.a?.automation).toEqual({});
  });
});

describe("the blobs a session names", () => {
  it("is every held source's blob, and nothing for a tone or an empty source", () => {
    const store = oneSource();
    addSource(store, "b", "Tone");
    addSource(store, "c", "Empty");
    addSource(store, "d", "Same bytes");
    patchSource(store, "a", { source: { blobId: "audio-1" } });
    patchSource(store, "b", { source: { gen: "sine" } });
    patchSource(store, "d", { source: { blobId: "audio-1" } });
    expect([...sessionBlobIds(sessionSnapshot(store.getState()))]).toEqual(["audio-1"]);
  });
});

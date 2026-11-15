// The store's own answers, for the writes the app reaches through but never asks about: which
// source a remove hands the selection to, what a write to a source nobody added does, and what a
// reorder and a whole-session replace leave behind (0008).
import { describe, expect, it } from "vitest";

import {
  activateSource,
  addSource,
  createSessionStore,
  patchRack,
  patchSource,
  removeSource,
  reorderSource,
  replaceSession,
  sourceIdsOf,
  sourceIn,
  type SessionReader,
} from "./store";

/** A session holding four sources, so a middle one has neighbors on both sides. */
const fourSources = () => {
  const store = createSessionStore();
  for (const id of ["a", "b", "c", "d"]) addSource(store, id, `source ${id}`);
  return store;
};

describe("a fresh session", () => {
  it("holds no source and names none active", () => {
    const state = createSessionStore().getState();
    expect(state.sourceList).toEqual([]);
    expect(state.sources).toEqual({});
    expect(state.activeSource).toBeNull();
    expect(state.master.effects).toEqual([]);
  });
});

describe("adding a source", () => {
  it("activates the first one added and leaves the selection alone after that", () => {
    const store = createSessionStore();
    addSource(store, "x", "Kick");
    addSource(store, "y", "Snare");
    expect(store.getState().activeSource).toBe("x");
    expect(store.getState().sourceList).toEqual([
      { id: "x", name: "Kick" },
      { id: "y", name: "Snare" },
    ]);
    expect(sourceIn(store.getState().sources, "y")).toMatchObject({
      params: { "source.gain": 1 },
      effects: [],
      source: null,
      muted: false,
      playing: false,
    });
  });
});

describe("removing a source", () => {
  it("hands the selection to whoever takes its slot, and leaves another's alone", () => {
    const store = fourSources();
    activateSource(store, "b");
    removeSource(store, "b");

    expect(sourceIdsOf(store.getState().sourceList)).toEqual(["a", "c", "d"]);
    expect(store.getState().activeSource).toBe("c");
    expect(store.getState().sources.b).toBeUndefined();

    activateSource(store, "d");
    removeSource(store, "a");
    expect(store.getState().activeSource).toBe("d");
  });

  it("leaves nothing active when the last source goes", () => {
    const store = createSessionStore();
    addSource(store, "only", "Only");
    removeSource(store, "only");
    expect(store.getState().activeSource).toBeNull();
    expect(store.getState().sourceList).toEqual([]);
  });

  it("an id given back is a new source, with nothing of the old one", () => {
    const store = createSessionStore();
    addSource(store, "a", "First");
    patchSource(store, "a", { muted: true });
    removeSource(store, "a");
    // No spent-id list: the id is the caller's, and reusing it is the caller's call (0008).
    addSource(store, "a", "Second");
    expect(sourceIn(store.getState().sources, "a").muted).toBe(false);
  });
});

describe("reordering a source", () => {
  it("moves it to the slot asked for and answers with the slot it left", () => {
    const store = fourSources();
    const before = store.getState().sources;
    expect(reorderSource(store, "a", 2)).toBe(0);
    expect(sourceIdsOf(store.getState().sourceList)).toEqual(["b", "c", "a", "d"]);
    // Only the order moves: each source's own state keeps its identity.
    expect(store.getState().sources).toBe(before);
    expect(reorderSource(store, "a", 2)).toBeNull();
  });
});

describe("a source the session does not hold", () => {
  it("is a loud failure rather than one the store invents", () => {
    const store = createSessionStore();
    expect(() => {
      patchSource(store, "z", { duration: 4 });
    }).toThrow(/no source z/u);
    expect(() => sourceIn(store.getState().sources, "z")).toThrow(/unknown source: z/u);
    expect(() => reorderSource(store, "z", 0)).toThrow(/no source z/u);
    expect(Object.keys(store.getState().sources)).toEqual([]);
  });
});

describe("writing a rack", () => {
  it("writes a source's rack or the master's, leaving every other untouched", () => {
    const store = fourSources();
    const trim = {
      id: "t1",
      effect: "trim" as const,
      bypassed: false,
      params: { "trim.gain": 1 },
      automation: {},
      laneBounds: {},
    };
    const other = store.getState().sources.b;
    patchRack(store, "a", [trim]);
    expect(sourceIn(store.getState().sources, "a").effects).toEqual([trim]);
    expect(store.getState().sources.b).toBe(other);
    expect(store.getState().master.effects).toEqual([]);

    patchRack(store, null, [trim]);
    expect(store.getState().master.effects).toEqual([trim]);
  });
});

describe("replacing the session", () => {
  it("swaps every field in one write the reader sees once", () => {
    const store = fourSources();
    const reader: SessionReader = store;
    const fresh = createSessionStore();
    addSource(fresh, "z", "Zed");
    let writes = 0;
    reader.subscribe(() => {
      writes++;
    });
    replaceSession(store, fresh.getState());
    expect(writes).toBe(1);
    expect(sourceIdsOf(reader.getState().sourceList)).toEqual(["z"]);
    expect(reader.getState().activeSource).toBe("z");
  });
});

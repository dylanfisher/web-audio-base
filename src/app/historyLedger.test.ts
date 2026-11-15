// The ledger on its own: the bound on its checkpoints, what a drag costs it and what it holds of
// one. src/app/history.test.ts drives the same ledger through the instrument (0010).
import { describe, expect, it, vi } from "vitest";

import { sessionSnapshot, type Session } from "@/state/session";
import { addSource, createSessionStore, patchSource, sourceIn } from "@/state/store";

import { gestureOf, GESTURE_IDLE_MS, HISTORY_CAP, SessionHistory } from "./history";

/** A store holding one source, `a`, whose gain every case below moves. */
const oneSource = () => {
  const store = createSessionStore();
  addSource(store, "a", "A");
  const gain = (value: number): void => {
    patchSource(store, "a", (source) => ({ params: { ...source.params, "source.gain": value } }));
  };
  const take = (): Session => sessionSnapshot(store.getState());
  return { store, gain, take };
};

const gainOf = (session: Session | null): number | undefined =>
  session === null ? undefined : sourceIn(session.sources, "a").params["source.gain"];

describe("the history bound", () => {
  it("keeps exactly HISTORY_CAP undo checkpoints", () => {
    const { store, gain, take } = oneSource();
    const history = new SessionHistory(take());
    for (let index = 0; index <= HISTORY_CAP; index++) {
      gain(index / HISTORY_CAP);
      history.record(take);
    }
    for (let count = 0; count < HISTORY_CAP; count++) {
      expect(history.undoTarget()).not.toBeNull();
      history.commitUndo(sessionSnapshot(store.getState()));
    }
    expect(history.undoTarget()).toBeNull();
  });

  it("owns its checkpoints and lets go of an evicted one's blobs", () => {
    const { store, gain, take } = oneSource();
    const initial = take();
    const history = new SessionHistory(initial);
    sourceIn(initial.sources, "a").params["source.gain"] = 0.2;
    gain(0.5);
    history.record(take);
    const exposed = history.undoTarget();
    if (exposed === null) throw new Error("expected the initial checkpoint");
    sourceIn(exposed.sources, "a").params["source.gain"] = 0.8;
    expect(gainOf(history.undoTarget())).toBe(1);

    patchSource(store, "a", { source: { blobId: "evicted" } });
    history.record(take);
    patchSource(store, "a", { source: { gen: "sine" } });
    history.record(take);
    expect(history.blobIds()).toContain("evicted");
    for (let index = 1; index <= HISTORY_CAP; index++) {
      gain(index / (HISTORY_CAP + 1));
      history.record(take);
    }
    expect(history.blobIds()).not.toContain("evicted");
  });
});

// Each case keeps its whole commit timeline visible; split, the order under test would be hidden.
// oxlint-disable-next-line max-lines-per-function
describe("a gesture in the ledger", () => {
  /**
   * A drag commits per pointer event, and the only checkpoint of it that matters is where it ends:
   * the first commit opens the entry and every later one is held as the call that would take the
   * snapshot, spent once when the hand lets go. Twenty moves are two snapshots, not twenty.
   */
  it("takes one snapshot and one serialization for the rest of a drag", () => {
    const { gain, take: snapshot } = oneSource();
    const history = new SessionHistory(snapshot());
    const real = JSON.stringify.bind(JSON);
    let sessions = 0;
    let snapshots = 0;
    const moves = 20;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((value: unknown) => {
      const out = real(value);
      if (out.includes('"sourceList"')) sessions += 1;
      return out;
    });
    const take = (): Session => {
      snapshots += 1;
      return snapshot();
    };
    try {
      for (let index = 1; index <= moves; index++) {
        gain(index / (moves + 1));
        history.record(take, "a gain");
      }
      expect(snapshots).toBe(1);
      history.endGesture();
    } finally {
      spy.mockRestore();
    }
    expect(snapshots).toBe(2);
    expect(sessions).toBe(2);
    expect(gainOf(history.undoTarget())).toBe(1);
    history.commitUndo(snapshot());
    expect(gainOf(history.redoTarget())).toBe(moves / (moves + 1));
  });

  it("settles a drag before a commit under another key writes the store", () => {
    const { store, gain, take } = oneSource();
    const history = new SessionHistory(take());
    const order: string[] = [];
    // The facade's order: the ledger is asked before the store is written, because a held call
    // reads the store when it is spent.
    const commit = (key: string, value: number) => {
      history.settleFor(key);
      gain(value);
      history.record(() => {
        order.push(`${key} ${String(gainOf(take()))}`);
        return take();
      }, key);
    };
    commit("a gain", 0.9);
    commit("a gain", 0.8);
    commit("b gain", 0.7);
    expect(order).toEqual(["a gain 0.9", "a gain 0.8", "b gain 0.7"]);
    // Two entries: the drag, and the commit that closed it, and the drag ended where it reached.
    history.commitUndo(take());
    expect(gainOf(history.redoTarget())).toBe(0.7);
    expect(gainOf(history.undoTarget())).toBe(1);
    // The facade restores the target into the store before it commits the undo.
    gain(0.8);
    history.commitUndo(sessionSnapshot(store.getState()));
    expect(gainOf(history.redoTarget())).toBe(0.8);
  });

  it("leaves nothing to undo when a held drag came back to where it started", () => {
    const { gain, take } = oneSource();
    const history = new SessionHistory(take());
    for (const value of [0.5, 0.2, 1]) {
      gain(value);
      history.record(take, "a gain");
    }
    history.endGesture();
    expect(history.getState().canUndo).toBe(false);
  });

  it("hands blobIds the drag's own blobs before the hand has let go", () => {
    const { store, gain, take } = oneSource();
    const history = new SessionHistory(take());
    gain(0.5);
    history.record(take, "a gain");
    patchSource(store, "a", { source: { blobId: "held" } });
    history.record(take, "a gain");
    expect(history.blobIds().has("held")).toBe(true);
  });

  /** The checkpoint a commit hands in is the ledger's own from that line: a drag copies none. */
  it("copies nothing on any commit of a drag", () => {
    const { gain, take } = oneSource();
    const history = new SessionHistory(take());
    const spy = vi.spyOn(globalThis, "structuredClone");
    try {
      for (let index = 1; index <= 20; index++) {
        gain(index / 20);
        history.record(take, "a gain");
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * Nothing else holds the tree a commit hands in: `sessionSnapshot` builds it fresh, so later
   * store writes never reach it. Undo lands on the value the drag started from even when every
   * move's object is written through afterwards.
   */
  it("restores the value a drag started from whatever its moves' objects hold afterwards", () => {
    const { store, gain, take } = oneSource();
    const history = new SessionHistory(take());
    gain(0.5);
    history.record(take);
    const moves: Session[] = [];
    for (const value of [0.4, 0.3, 0.2]) {
      gain(value);
      const move = take();
      moves.push(move);
      history.record(() => move, "a gain");
    }
    for (const move of moves) sourceIn(move.sources, "a").params["source.gain"] = 0.9;
    sourceIn(store.getState().sources, "a").params["source.gain"] = 0.1;

    expect(gainOf(history.undoTarget())).toBe(0.5);
    history.commitUndo(take());
    expect(gainOf(history.undoTarget())).toBe(1);
  });

  it("opens a new entry once an open gesture has gone quiet", () => {
    const { gain, take } = oneSource();
    let wall = 0;
    const history = new SessionHistory(take(), () => wall);
    const drag = (value: number): void => {
      history.settleFor("a gain");
      gain(value);
      history.record(take, "a gain");
    };
    drag(0.9);
    wall += GESTURE_IDLE_MS;
    drag(0.8);
    wall += GESTURE_IDLE_MS + 1;
    drag(0.7);

    history.commitUndo(take());
    expect(gainOf(history.undoTarget())).toBe(1);
    expect(gainOf(history.redoTarget())).toBe(0.7);
  });

  it("truncates redo when a commit diverges from an undone checkpoint", () => {
    const { gain, take } = oneSource();
    const history = new SessionHistory(take());
    gain(0.5);
    history.record(take);
    history.commitUndo(take());
    expect(history.getState()).toEqual({ canUndo: false, canRedo: true });
    gain(0.3);
    history.record(take);
    expect(history.getState()).toEqual({ canUndo: true, canRedo: false });
  });

  it("records nothing for a commit that changed nothing durable", () => {
    const { take } = oneSource();
    const history = new SessionHistory(take());
    history.record(take);
    expect(history.getState().canUndo).toBe(false);
  });
});

describe("what one gesture is", () => {
  it("keys a value and its lane by (rack, instance, parameter), and nothing else at all", () => {
    const set = gestureOf({ t: "param.set", source: "a", param: "source.gain", value: 1 });
    const lane = gestureOf({ t: "automation.set", source: "a", param: "source.gain", points: [] });
    expect(set).not.toBeNull();
    expect(lane).toBe(set);
    // An opaque id may hold any character, so no separator can join two of them ambiguously.
    expect(
      gestureOf({ t: "param.set", source: "a b", param: "trim.gain", instance: "c", value: 1 }),
    ).not.toBe(
      gestureOf({ t: "param.set", source: "a", param: "trim.gain", instance: "b c", value: 1 }),
    );
    expect(
      gestureOf({ t: "param.set", source: null, instance: "m", param: "trim.gain", value: 1 }),
    ).not.toBe(
      gestureOf({ t: "param.set", source: "a", instance: "m", param: "trim.gain", value: 1 }),
    );
    expect(gestureOf({ t: "source.mute", source: "a", muted: true })).toBeNull();
    expect(
      gestureOf({ t: "automation.span", source: "a", param: "source.gain", span: 2 }),
    ).toBeNull();
  });
});

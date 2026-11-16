/**
 * History through the instrument: undo, redo and a group as commands, a drag as one entry, and a
 * restore that leaves a playing source playing (0010).
 */
// Each case keeps its whole command timeline visible; split, the order under test is hidden.
// oxlint-disable max-lines
import { describe, expect, it } from "vitest";

import { fromIds } from "@/lib/records";
import type { Session } from "@/state/session";
import {
  patchSource,
  sourceIdsOf,
  sourceIn,
  type SessionStore,
  type SourceId,
} from "@/state/store";

import type { Emit, Engine, PreparedRestore } from "./audioEngine";
import { manualClock } from "./clock";
import type { Command, GroupedEditCommand } from "./commands";
import { silentEngine } from "./engineDouble";
// One over the cap, and it is the instrument every case drives.
// oxlint-disable-next-line import/max-dependencies
import { createInstrument, type Instrument } from "./facade";
import { GESTURE_IDLE_MS } from "./history";

/** Enough microtask turns for a restore to prepare, commit and report. */
const turns = async (): Promise<void> => {
  for (let remaining = 20; remaining > 0; remaining--) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};

/** An instrument holding source `a`, so a case starts one undo away from an empty session. */
/**
 * The wall clock every instrument here times a gesture's quiet on: held still unless a case moves
 * it, so no case depends on how fast the machine runs it.
 */
let wall = 0;
const still = { wall: () => wall };

function withSource(makeEngine?: Parameters<typeof createInstrument>[1]): Instrument {
  const instrument = createInstrument(manualClock(), makeEngine, still);
  instrument.send({ t: "source.add", source: "a", name: "A" });
  return instrument;
}

const gainOf = (instrument: Instrument): number | undefined =>
  instrument.probe().sources.a?.params["source.gain"];

const gain = (value: number): GroupedEditCommand => ({
  t: "param.set",
  source: "a",
  param: "source.gain",
  value,
});

const errors = (instrument: Instrument) =>
  instrument.ring().flatMap((event) => (event.t === "error" ? [event.detail] : []));

/** A prepared restore that does nothing, measuring the generated length for every source. */
const prepared = (session: Session, over: Partial<PreparedRestore> = {}): PreparedRestore => ({
  durations: fromIds(sourceIdsOf(session.sourceList), (id) =>
    sourceIn(session.sources, id).source === null ? 0 : 3,
  ),
  commit: () => {},
  discard: () => {},
  ...over,
});

/**
 * A graph double with a transport: it plays, holds a playhead a seek moves, and, like the real
 * host, committing a prepared restore disposes every voice it had. A source still playing on the
 * other side of one is a source the facade restarted.
 */
const transportEngine = (
  store: SessionStore,
  emit: Emit,
  seeks: { source: SourceId; at: number }[],
): Engine => {
  const at = new Map<SourceId, number>();
  const playing = new Set<SourceId>();
  return silentEngine({
    play: (source) => {
      playing.add(source);
      patchSource(store, source, { playing: true, paused: null });
      emit({ t: "source.started", source, offset: at.get(source) ?? 0 }, 0);
    },
    planned: (source) => playing.has(source),
    seek: (source, position) => {
      at.set(source, position);
      seeks.push({ source, at: position });
    },
    peek: (source, out) => {
      out.position = source === null ? 0 : (at.get(source) ?? 0);
    },
    prepareRestore: (session) =>
      Promise.resolve(
        prepared(session, {
          commit: (restarting = new Set()) => {
            for (const source of playing) {
              if (restarting.has(source)) continue;
              patchSource(store, source, { playing: false, paused: at.get(source) ?? 0 });
              emit({ t: "source.stopped", source, reason: "command" }, 0);
            }
            playing.clear();
            at.clear();
          },
        }),
      ),
  });
};

// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("history commands", () => {
  it("says so when there is nothing to undo, and takes a group back as one entry", async () => {
    const instrument = createInstrument(manualClock(), undefined, still);
    instrument.send({ t: "history.undo" });
    await turns();
    expect(errors(instrument).at(-1)).toMatch(/undo history is empty/u);

    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send(gain(0.5));
    instrument.send({
      t: "history.group",
      commands: [gain(0.75), { t: "source.mute", source: "a", muted: true }],
    });
    await turns();
    expect(instrument.probe().sources.a).toMatchObject({ muted: true });

    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.5);
    // The mute is durable, so it is undone like any value (0009).
    expect(instrument.probe().sources.a?.muted).toBe(false);
    expect(instrument.ring().at(-1)).toMatchObject({ t: "history.undone" });
    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(1);
  });

  it("truncates redo after a divergent durable edit", async () => {
    const instrument = withSource();
    instrument.send(gain(0.5));
    instrument.send({ t: "gesture.end" });
    instrument.send(gain(0.75));
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.history.getState().canRedo).toBe(true);

    instrument.send(gain(0.25));
    expect(instrument.history.getState().canRedo).toBe(false);
    instrument.send({ t: "history.redo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.25);
    expect(errors(instrument).at(-1)).toMatch(/redo history is empty/u);
  });

  it("makes no entry for an empty group or one that changes nothing", async () => {
    const instrument = withSource();
    instrument.send({ t: "history.group", commands: [] });
    instrument.send({ t: "history.group", commands: [gain(1)] });
    await turns();
    // The one entry there is, is the source.add.
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sourceList).toEqual([]);
    expect(instrument.history.getState()).toEqual({ canUndo: false, canRedo: true });
  });

  it("checks every grouped command before any of them runs, and refuses one that may not group", async () => {
    const instrument = withSource();
    const missingValue: unknown = {
      t: "history.group",
      commands: [gain(0.5), { t: "param.set", source: "a", param: "source.gain" }],
    };
    // The untyped wire is the behavior under test.
    // oxlint-disable-next-line no-unsafe-type-assertion
    instrument.send(missingValue as Command);
    await turns();
    expect(gainOf(instrument)).toBe(1);

    const nested: unknown = { t: "history.group", commands: [{ t: "history.undo" }] };
    // oxlint-disable-next-line no-unsafe-type-assertion
    instrument.send(nested as Command);
    await turns();
    expect(errors(instrument).at(-1)).toMatch(/non-groupable command: history.undo/u);
  });

  it("refuses a malformed groupable command identically at both doors", async () => {
    // The wire check of a groupable command has one home, and this pairing keeps it there: a
    // check on one path and not the other is a command refused in a group and taken alone.
    const malformed: unknown[] = [
      { t: "source.add", source: "", name: "B" },
      { t: "source.add", source: "b" },
      { t: "source.load", source: "a", ref: { blobId: "" } },
      { t: "source.mute", source: "a", muted: "yes" },
      { t: "param.set", source: "a", param: "nope", value: 1 },
      { t: "param.set", source: "a", param: "source.gain", value: "loud" },
      { t: "automation.set", source: "a", param: "source.gain", points: "none" },
      { t: "effect.add", source: "a", id: "one", effect: "nope" },
      { t: "effect.reorder", source: "a", instance: "one", index: 0.5 },
    ];
    for (const command of malformed) {
      const instrument = withSource();
      let alone = "";
      try {
        // oxlint-disable-next-line no-unsafe-type-assertion
        instrument.send(command as Command);
      } catch (error) {
        alone = error instanceof Error ? error.message : String(error);
      }
      expect(alone).not.toBe("");
      // oxlint-disable-next-line no-unsafe-type-assertion
      instrument.send({ t: "history.group", commands: [command as GroupedEditCommand] });
      // oxlint-disable-next-line no-await-in-loop
      await turns();
      expect(errors(instrument).at(-1)).toBe(`history.group: TypeError: ${alone}`);
    }
  });

  it("rolls a failing group back and publishes none of the facts it had made", async () => {
    let commits = 0;
    const instrument = withSource(() =>
      silentEngine({
        prepareRestore: (session) =>
          Promise.resolve(
            prepared(session, {
              commit: () => {
                commits++;
              },
            }),
          ),
      }),
    );
    instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
    const afterSetup = instrument.ring().at(-1)?.seq ?? -1;

    instrument.send({
      t: "history.group",
      commands: [gain(0.5), { t: "effect.add", source: "a", id: "t", effect: "trim" }],
    });
    await turns();

    expect(gainOf(instrument)).toBe(1);
    expect(commits).toBe(1);
    expect(instrument.ring().filter((event) => event.seq > afterSetup)).toMatchObject([
      { t: "error", detail: /instance already held: t/u },
    ]);
    // Nothing entered history: the next undo takes back the effect.add before the group.
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sources.a?.effects).toEqual([]);
  });

  it("runs a command sent after a group only once the group is done", async () => {
    const instrument = withSource();
    instrument.send({ t: "history.group", commands: [gain(0.5)] });
    instrument.send(gain(0.25));
    await turns();
    expect(gainOf(instrument)).toBe(0.25);
  });

  it("discards an undo prepared before a newer durable edit", async () => {
    let release: (() => void) | undefined;
    let commits = 0;
    let discards = 0;
    const instrument = withSource(() =>
      silentEngine({
        prepareRestore: (session) =>
          new Promise((resolve) => {
            release = () => {
              resolve(
                prepared(session, {
                  commit: () => {
                    commits++;
                  },
                  discard: () => {
                    discards++;
                  },
                }),
              );
            };
          }),
      }),
    );
    instrument.send(gain(0.5));
    instrument.send({ t: "history.undo" });
    await turns();
    instrument.send(gain(0.25));
    release?.();
    await turns();

    expect(gainOf(instrument)).toBe(0.25);
    expect({ commits, discards }).toEqual({ commits: 0, discards: 1 });
    expect(instrument.ring().some((event) => event.t === "history.undone")).toBe(false);
    // Landing nowhere is said on the log, not left to be noticed.
    expect(errors(instrument)).toEqual([
      "history.undo: overtaken by a later edit, so it lands nowhere",
    ]);
  });

  it("says why on the log when the graph cannot be rebuilt, and changes nothing", async () => {
    const instrument = withSource(() =>
      silentEngine({ prepareRestore: () => Promise.reject(new Error("missing blob: x")) }),
    );
    instrument.send(gain(0.5));
    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.5);
    expect(errors(instrument).at(-1)).toBe("history.undo: Error: missing blob: x");
    expect(instrument.history.getState().canUndo).toBe(true);
  });
});

/** A knob drag arrives as a stream of `param.set`: undo takes the whole movement back. */
// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("undo undoes a gesture", () => {
  it("takes back one whole drag as one entry, and a second control as its own", async () => {
    const instrument = withSource();
    for (const value of [0.9, 0.8, 0.7, 0.6, 0.5]) instrument.send(gain(value));
    instrument.send({ t: "source.mute", source: "a", muted: true });
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sources.a).toMatchObject({ muted: false });
    expect(gainOf(instrument)).toBe(0.5);

    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(1);
    // And back again: the whole drag is one redo too, not five.
    instrument.send({ t: "history.redo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.5);
    expect(instrument.ring().at(-1)).toMatchObject({ t: "history.redone" });
  });

  it("separates two drags of one knob by a quiet longer than the backstop", async () => {
    const instrument = withSource();
    for (const value of [0.9, 0.8]) instrument.send(gain(value));
    wall += GESTURE_IDLE_MS + 1;
    for (const value of [0.7, 0.6]) instrument.send(gain(value));
    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.8);
  });

  it("separates two drags of one knob by the hand that let go between them", async () => {
    const instrument = withSource();
    for (const value of [0.9, 0.8]) instrument.send(gain(value));
    instrument.send({ t: "gesture.end" });
    for (const value of [0.7, 0.6]) instrument.send(gain(value));
    instrument.send({ t: "gesture.end" });

    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.8);
    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(1);
  });

  it("leaves no entry for a drag that comes back to where it started", async () => {
    const instrument = withSource();
    for (const value of [0.5, 0.2, 1]) instrument.send(gain(value));
    instrument.send({ t: "gesture.end" });
    // The next undo is the source.add before the drag.
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sourceList).toEqual([]);
  });

  it("puts the lane back when the drag that replaced it is undone", async () => {
    const instrument = withSource();
    const lane = [
      { at: 0, value: 0.2 },
      { at: 1, value: 0.8 },
    ];
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: lane });
    instrument.send({ t: "gesture.end" });
    // A hand moving an automated knob: the lane cleared and the value replacing it in one
    // group, which opens the gesture the rest of the drag joins.
    instrument.send({
      t: "history.group",
      commands: [{ t: "automation.set", source: "a", param: "source.gain", points: [] }, gain(0.6)],
    });
    instrument.send(gain(0.4));
    instrument.send(gain(0.3));
    await turns();
    expect(instrument.probe().sources.a?.automation["source.gain"]).toBeUndefined();

    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sources.a?.automation["source.gain"]).toEqual(lane);
    expect(gainOf(instrument)).toBe(1);
  });

  it("removes the source an undone source.add put there", async () => {
    const instrument = withSource();
    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sourceList).toEqual([]);
    expect(() => instrument.peek("a")).toThrow(/no source a/u);
  });
});

// One case list over one shared fixture: its length is how many cases there are.
// oxlint-disable-next-line max-lines-per-function
describe("a restore and the transport", () => {
  it("leaves a playing source playing, reading from where the undo found it", async () => {
    const seeks: { source: SourceId; at: number }[] = [];
    const instrument = withSource((store, emit) => transportEngine(store, emit, seeks));
    instrument.send({ t: "source.load", source: "a", ref: { gen: "sine" } });
    instrument.send({ t: "source.seek", source: "a", position: 1.25 });
    instrument.send({ t: "source.play", source: "a" });
    instrument.send(gain(0.5));
    seeks.length = 0;
    const before = instrument.ring().at(-1)?.seq ?? -1;

    instrument.send({ t: "history.undo" });
    await turns();
    expect(seeks).toEqual([{ source: "a", at: 1.25 }]);
    expect(instrument.probe().sources.a?.playing).toBe(true);
    expect(gainOf(instrument)).toBe(1);
    // A restart is not a stop, so nothing on the log may read as one (0006).
    const since = instrument.ring().filter((event) => event.seq > before);
    expect(since.map((event) => event.t)).not.toContain("source.stopped");
    expect(since.map((event) => event.t)).toContain("source.started");
  });

  it("leaves a playing source playing when a failed group is rolled back", async () => {
    const seeks: { source: SourceId; at: number }[] = [];
    const instrument = withSource((store, emit) => transportEngine(store, emit, seeks));
    instrument.send({ t: "source.load", source: "a", ref: { gen: "sine" } });
    instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
    instrument.send({ t: "source.seek", source: "a", position: 0.5 });
    instrument.send({ t: "source.play", source: "a" });
    seeks.length = 0;
    const before = instrument.ring().at(-1)?.seq ?? -1;
    instrument.send({
      t: "history.group",
      commands: [gain(0.5), { t: "effect.add", source: "a", id: "t", effect: "trim" }],
    });
    await turns();
    expect(gainOf(instrument)).toBe(1);
    expect(seeks).toEqual([{ source: "a", at: 0.5 }]);
    expect(instrument.probe().sources.a?.playing).toBe(true);
    const since = instrument.ring().filter((event) => event.seq > before);
    expect(since.map((event) => event.t)).not.toContain("source.stopped");
  });

  it("does not carry a playhead onto a source the checkpoint changed", async () => {
    const seeks: { source: SourceId; at: number }[] = [];
    const instrument = withSource((store, emit) => transportEngine(store, emit, seeks));
    instrument.send({ t: "source.load", source: "a", ref: { gen: "sine" } });
    instrument.send({ t: "source.load", source: "a", ref: { gen: "noise" } });
    instrument.send({ t: "source.seek", source: "a", position: 2.75 });
    instrument.send({ t: "source.play", source: "a" });
    seeks.length = 0;

    instrument.send({ t: "history.undo" });
    await turns();
    expect(instrument.probe().sources.a?.source).toEqual({ gen: "sine" });
    expect(seeks).toEqual([]);
    expect(instrument.probe().sources.a?.playing).toBe(false);
  });
});

describe("an instrument built without history", () => {
  it("still runs a group whole, keeps no entry for it, and refuses an undo on the log", async () => {
    const instrument = createInstrument(manualClock(), undefined, { ...still, history: false });
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send({
      t: "history.group",
      commands: [gain(0.75), { t: "source.mute", source: "a", muted: true }],
    });
    await turns();
    expect(instrument.probe().sources.a).toMatchObject({ muted: true });
    expect(instrument.history.getState()).toEqual({ canUndo: false, canRedo: false });

    instrument.send({ t: "history.undo" });
    await turns();
    expect(gainOf(instrument)).toBe(0.75);
    expect(errors(instrument)).toEqual(["history.undo: this instrument records no history"]);
  });
});

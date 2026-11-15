// Command-chain tests for the source list itself: a session's sources are added, removed,
// reordered, activated, muted and renamed by command, and nothing else changes them (0008).
import { describe, expect, it } from "vitest";

import { sessionSnapshot, validateSession } from "@/state/session";
import { sourceIdsOf } from "@/state/store";

import { manualClock } from "./clock";
import type { Command } from "./commands";
import type { Event } from "./events";
import { createInstrument } from "./facade";

/** An instrument holding the sources named, added by the one command that makes one. */
const holding = (ids: readonly string[], at = 0) => {
  const instrument = createInstrument(manualClock(at));
  for (const id of ids) instrument.send({ t: "source.add", source: id, name: `source ${id}` });
  return instrument;
};

/** Every event the instrument emits from here on, as it is emitted. */
const recorder = (instrument: ReturnType<typeof createInstrument>): Event[] => {
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  return events;
};

// The JSON wire is what is under test, so a command arrives untyped.
// oxlint-disable-next-line no-unsafe-type-assertion
const wire = (json: string) => JSON.parse(json) as Command;

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("the source list", () => {
  it("boots holding no source and naming none active", () => {
    const probe = createInstrument(manualClock()).probe();
    expect(probe.sourceList).toEqual([]);
    expect(probe.sources).toEqual({});
    expect(probe.activeSource).toBeNull();
  });

  it.each([
    { name: "removing one", command: { t: "source.remove" } },
    { name: "activating one", command: { t: "source.activate" } },
    { name: "muting one", command: { t: "source.mute", muted: true } },
    { name: "renaming one", command: { t: "source.rename", name: "x" } },
    { name: "moving one", command: { t: "source.reorder", index: 0 } },
  ])("throws for a command $name the session does not hold", ({ command }) => {
    const instrument = holding(["a"]);
    // oxlint-disable-next-line no-unsafe-type-assertion -- the JSON wire is what is under test
    const sent = { ...command, source: "ghost" } as Command;
    expect(() => {
      instrument.send(sent);
    }).toThrow(/unknown source: ghost/u);
    expect(sourceIdsOf(instrument.probe().sourceList)).toEqual(["a"]);
  });

  it("adds a source by its own id, once, activating the first and saying so", () => {
    const instrument = createInstrument(manualClock());
    const events = recorder(instrument);

    instrument.send({ t: "source.add", source: "a", name: "Kick" });
    instrument.send({ t: "source.add", source: "b", name: "Snare" });
    instrument.send({ t: "source.add", source: "b", name: "Again" });

    expect(instrument.probe().sourceList).toEqual([
      { id: "a", name: "Kick" },
      { id: "b", name: "Snare" },
    ]);
    expect(instrument.probe().activeSource).toBe("a");
    expect(instrument.probe().sources.b).toMatchObject({ source: null, effects: [] });
    expect(events).toMatchObject([
      { t: "source.added", source: "a", name: "Kick" },
      { t: "source.activated", source: "a" },
      { t: "source.added", source: "b", name: "Snare" },
      { t: "error", detail: /source\.add: source already exists: b/u },
    ]);
  });

  it("refuses an id or a name that is not durable text, before anything moves", () => {
    const instrument = createInstrument(manualClock());
    const events = recorder(instrument);
    expect(() => {
      instrument.send(wire('{"t":"source.add","source":"","name":"x"}'));
    }).toThrow(/source\.add source is not a non-empty string/u);
    expect(() => {
      instrument.send(wire('{"t":"source.add","source":"a","name":7}'));
    }).toThrow(/source\.add name is not a non-empty string/u);
    expect(instrument.probe().sourceList).toEqual([]);
    expect(events).toEqual([]);
  });

  it("removes a source and hands the selection to the one that takes its slot", () => {
    const instrument = holding(["a", "b", "c"]);
    instrument.send({ t: "source.activate", source: "b" });
    const events = recorder(instrument);

    instrument.send({ t: "source.remove", source: "b" });

    expect(sourceIdsOf(instrument.probe().sourceList)).toEqual(["a", "c"]);
    expect(instrument.probe().sources.b).toBeUndefined();
    expect(instrument.probe().activeSource).toBe("c");
    expect(events).toMatchObject([
      { t: "source.removed", source: "b" },
      { t: "source.activated", source: "c" },
    ]);
  });

  it("says nothing about the selection when the source removed was not the active one", () => {
    const instrument = holding(["a", "b"]);
    const events = recorder(instrument);
    instrument.send({ t: "source.remove", source: "b" });
    expect(events).toMatchObject([{ t: "source.removed", source: "b" }]);
    expect(events).toHaveLength(1);
  });

  it("lets the last source go, and the next one added becomes active again", () => {
    const instrument = holding(["a"]);
    instrument.send({ t: "source.remove", source: "a" });
    expect(instrument.probe()).toMatchObject({ sourceList: [], sources: {}, activeSource: null });

    instrument.send({ t: "source.add", source: "solo", name: "Solo" });
    expect(instrument.probe()).toMatchObject({
      sourceList: [{ id: "solo", name: "Solo" }],
      activeSource: "solo",
    });
  });
});

describe("moving a source", () => {
  it("moves one source to the slot it landed on and touches no source's own state", () => {
    const instrument = holding(["a", "b", "c"]);
    const before = sessionSnapshot(instrument.state.getState()).sources;
    const events = recorder(instrument);

    instrument.send({ t: "source.reorder", source: "a", index: 2 });

    const session = sessionSnapshot(instrument.state.getState());
    expect(sourceIdsOf(session.sourceList)).toEqual(["b", "c", "a"]);
    expect(session.sources).toEqual(before);
    expect(session.activeSource).toBe("a");
    expect(events).toMatchObject([{ t: "source.reordered", source: "a", from: 0, to: 2 }]);
  });

  it("clamps an index past either end and says nothing when the source is already there", () => {
    const instrument = holding(["a", "b", "c"]);
    const events = recorder(instrument);

    instrument.send({ t: "source.reorder", source: "a", index: 9 });
    instrument.send({ t: "source.reorder", source: "a", index: 2 });
    instrument.send({ t: "source.reorder", source: "a", index: -4 });

    expect(sourceIdsOf(instrument.probe().sourceList)).toEqual(["a", "b", "c"]);
    expect(events.filter((event) => event.t === "source.reordered")).toMatchObject([
      { from: 0, to: 2 },
      { from: 2, to: 0 },
    ]);
  });

  it("survives a reload as the order the session was left in", () => {
    const instrument = holding(["a", "b", "c"]);
    instrument.send({ t: "source.reorder", source: "a", index: 2 });
    const session = validateSession(
      JSON.parse(JSON.stringify(sessionSnapshot(instrument.state.getState()))),
    );
    expect(sourceIdsOf(session.sourceList)).toEqual(["b", "c", "a"]);
  });

  it("throws for an index that is not a whole number, as malformed wire input", () => {
    const instrument = holding(["a"]);
    expect(() => {
      instrument.send({ t: "source.reorder", source: "a", index: 0.5 });
    }).toThrow(/index is not an integer/u);
  });
});

describe("the active source", () => {
  it("round-trips activation through JSON, state and one event", () => {
    const instrument = holding(["a", "b"], 3);
    const events = recorder(instrument);

    instrument.send(wire(JSON.stringify({ t: "source.activate", source: "b" })));
    instrument.send({ t: "source.activate", source: "b" });

    expect(instrument.probe().activeSource).toBe("b");
    expect(events).toMatchObject([{ t: "source.activated", source: "b", at: 3 }]);
    expect(events).toHaveLength(1);
  });
});

describe("mute and name", () => {
  it("holds the state a mute says, with nothing loaded, and carries it into the session", () => {
    const instrument = holding(["a"]);
    const events = recorder(instrument);

    instrument.send({ t: "source.mute", source: "a", muted: true });
    instrument.send({ t: "source.mute", source: "a", muted: true });

    expect(instrument.probe().sources.a?.muted).toBe(true);
    expect(sessionSnapshot(instrument.state.getState()).sources.a?.muted).toBe(true);
    // Said as the state it is now in, every time it is said: a replayed line lands the same.
    expect(events).toMatchObject([
      { t: "source.mute.changed", source: "a", muted: true },
      { t: "source.mute.changed", source: "a", muted: true },
    ]);
    expect(() => {
      instrument.send(wire('{"t":"source.mute","source":"a","muted":"yes"}'));
    }).toThrow(/source\.mute muted is not a boolean/u);
  });

  it("renames a source in the list, and refuses a name that is not durable text", () => {
    const instrument = holding(["a", "b"]);
    const events = recorder(instrument);

    instrument.send({ t: "source.rename", source: "b", name: "Low end" });

    expect(instrument.probe().sourceList).toEqual([
      { id: "a", name: "source a" },
      { id: "b", name: "Low end" },
    ]);
    expect(events).toMatchObject([{ t: "source.renamed", source: "b", name: "Low end" }]);
    expect(() => {
      instrument.send({ t: "source.rename", source: "b", name: "" });
    }).toThrow(/source\.rename name is not a non-empty string/u);
    expect(instrument.probe().sourceList[1]?.name).toBe("Low end");
  });
});

// A copy of an instance, and an instance carried to another rack: both replayed through the one
// restoration order as one history entry (0003, 0010).
import { describe, expect, it } from "vitest";

import { rackIn } from "@/state/store";

import { manualClock } from "./clock";
import type { Command } from "./commands";
import { createInstrument, type Instrument } from "./facade";
import { instanceIn } from "./rackProbe";

const LANE = [
  { at: 0, value: 0.5 },
  { at: 1, value: 1.5 },
];

/** Enough microtask turns for a group to run and record. */
const turns = async (): Promise<void> => {
  for (let remaining = 20; remaining > 0; remaining--) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};

/** Source `a` holding `one` (dressed: a value, a bypass, a lane and its window) then `two`. */
function dressed(): Instrument {
  const instrument = createInstrument(manualClock());
  const commands: Command[] = [
    { t: "source.add", source: "a", name: "A" },
    { t: "effect.add", source: "a", id: "one", effect: "trim" },
    { t: "effect.add", source: "a", id: "two", effect: "trim" },
    { t: "param.set", source: "a", instance: "one", param: "trim.gain", value: 0.75 },
    { t: "effect.bypass", source: "a", instance: "one", bypassed: true },
    { t: "automation.set", source: "a", instance: "one", param: "trim.gain", points: LANE },
    {
      t: "automation.bounds",
      source: "a",
      instance: "one",
      param: "trim.gain",
      bounds: { min: 0.25, max: 1.25 },
    },
    { t: "gesture.end" },
  ];
  for (const cmd of commands) instrument.send(cmd);
  return instrument;
}

const ids = (instrument: Instrument, rack: string | null) =>
  rackIn(instrument.state.getState(), rack).effects.map((entry) => entry.id);

const errors = (instrument: Instrument) =>
  instrument.ring().flatMap((event) => (event.t === "error" ? [event.detail] : []));

// Each case keeps one whole copy or move visible, from the setup to what the undo leaves.
// oxlint-disable-next-line max-lines-per-function
describe("effect.duplicate", () => {
  it("copies everything the instance holds onto an id of its own, right after it", async () => {
    const instrument = dressed();
    instrument.send({ t: "effect.duplicate", source: "a", instance: "one", id: "copy" });
    await turns();
    expect(ids(instrument, "a")).toEqual(["one", "copy", "two"]);
    const { id: _original, ...original } = instanceIn(instrument, "a", "one");
    const { id: _copy, ...copy } = instanceIn(instrument, "a", "copy");
    expect(copy).toEqual(original);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "effect.duplicated",
      source: "a",
      instance: "one",
      to: "copy",
      effect: "trim",
    });
  });

  it("copies an instance on the master too", async () => {
    const instrument = createInstrument(manualClock());
    instrument.send({ t: "effect.add", source: null, id: "m", effect: "trim" });
    instrument.send({ t: "effect.duplicate", source: null, instance: "m", id: "m2" });
    await turns();
    expect(ids(instrument, null)).toEqual(["m", "m2"]);
  });

  it("takes the whole copy back on one undo", async () => {
    const instrument = dressed();
    instrument.send({ t: "effect.duplicate", source: "a", instance: "one", id: "copy" });
    await turns();
    instrument.send({ t: "history.undo" });
    await turns();
    expect(ids(instrument, "a")).toEqual(["one", "two"]);
  });

  it("says so for an instance the rack does not hold, or an id it already holds, and adds nothing", async () => {
    const instrument = dressed();
    instrument.send({ t: "effect.duplicate", source: "a", instance: "gone", id: "copy" });
    instrument.send({ t: "effect.duplicate", source: "a", instance: "one", id: "two" });
    await turns();
    expect(ids(instrument, "a")).toEqual(["one", "two"]);
    expect(errors(instrument)).toEqual([
      "source a: instance is not held: gone",
      "effect.duplicate: instance already held: two",
    ]);
  });

  it("refuses a copy id that is not an instance id at the door", () => {
    const instrument = dressed();
    const malformed: unknown = { t: "effect.duplicate", source: "a", instance: "one", id: "" };
    expect(() => {
      // The untyped wire is the behavior under test.
      // oxlint-disable-next-line no-unsafe-type-assertion
      instrument.send(malformed as Command);
    }).toThrow(/effect\.duplicate id/u);
  });

  it("may not sit inside a group, which it already is", async () => {
    const instrument = dressed();
    const nested: unknown = {
      t: "history.group",
      commands: [{ t: "effect.duplicate", source: "a", instance: "one", id: "copy" }],
    };
    // oxlint-disable-next-line no-unsafe-type-assertion
    instrument.send(nested as Command);
    await turns();
    expect(errors(instrument).at(-1)).toMatch(/non-groupable command: effect\.duplicate/u);
  });
});

// Each case keeps one whole copy or move visible, from the setup to what the undo leaves.
// oxlint-disable-next-line max-lines-per-function
describe("effect.move", () => {
  it("carries an instance whole into another rack, at the slot it names", async () => {
    const instrument = dressed();
    instrument.send({ t: "effect.add", source: null, id: "m", effect: "trim" });
    const held = instanceIn(instrument, "a", "one");
    instrument.send({ t: "effect.move", from: "a", to: null, instance: "one", index: 0 });
    await turns();
    expect(ids(instrument, "a")).toEqual(["two"]);
    expect(ids(instrument, null)).toEqual(["one", "m"]);
    expect(instanceIn(instrument, null, "one")).toEqual(held);
    expect(instrument.ring().at(-1)).toMatchObject({
      t: "effect.moved",
      from: "a",
      to: null,
      instance: "one",
      effect: "trim",
      index: 0,
    });
  });

  it("puts it back where it came from on one undo", async () => {
    const instrument = dressed();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    instrument.send({ t: "effect.move", from: "a", to: "b", instance: "one", index: 9 });
    await turns();
    expect(ids(instrument, "b")).toEqual(["one"]);
    instrument.send({ t: "history.undo" });
    await turns();
    expect(ids(instrument, "a")).toEqual(["one", "two"]);
    expect(ids(instrument, "b")).toEqual([]);
  });

  it("says so when the instance is not there or its id is taken where it is going", async () => {
    const instrument = dressed();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    instrument.send({ t: "effect.add", source: "b", id: "one", effect: "trim" });
    instrument.send({ t: "effect.move", from: "a", to: "b", instance: "gone", index: 0 });
    instrument.send({ t: "effect.move", from: "a", to: "b", instance: "one", index: 0 });
    await turns();
    expect(ids(instrument, "a")).toEqual(["one", "two"]);
    expect(errors(instrument)).toEqual([
      "source a: instance is not held: gone",
      "source b: instance already held: one",
    ]);
  });

  it("refuses a move inside one rack, which is effect.reorder", () => {
    const instrument = dressed();
    expect(() => {
      instrument.send({ t: "effect.move", from: "a", to: "a", instance: "one", index: 1 });
    }).toThrow(/effect\.reorder/u);
  });
});

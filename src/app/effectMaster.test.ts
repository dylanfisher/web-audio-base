// Command-chain tests for the master rack: every rack command reaching it at `source: null`, and
// the guard that refuses that address with no instance beside it (0003, 0004).
import { describe, expect, it } from "vitest";

import type { EffectInstanceId } from "@/audio/effects/contract";
import type { EffectId } from "@/audio/effects/registry";
import type { RackId } from "@/state/store";

import { manualClock } from "./clock";
import type { Command } from "./commands";
import { silentEngine } from "./engineDouble";
import type { Event } from "./events";
import { createInstrument, type Instrument } from "./facade";
import { instanceIn } from "./rackProbe";

/** Which rack the graph was told about, beside what it was told. */
type RackCalls = {
  added: [rack: RackId, instance: EffectInstanceId, effect: EffectId][];
  values: [rack: RackId, instance: EffectInstanceId | null, value: number][];
  removed: [rack: RackId, instance: EffectInstanceId][];
  bypassed: [rack: RackId, instance: EffectInstanceId, bypassed: boolean][];
  orders: [rack: RackId, order: EffectInstanceId[]][];
};

const rackInstrument = (): { instrument: Instrument; calls: RackCalls; events: Event[] } => {
  const calls: RackCalls = { added: [], values: [], removed: [], bypassed: [], orders: [] };
  const instrument = createInstrument(manualClock(), () =>
    silentEngine({
      addEffect: (rack, instance, effect) => {
        calls.added.push([rack, instance, effect]);
        return calls.added.length - 1;
      },
      setParam: (rack, instance, _param, value) => {
        calls.values.push([rack, instance, value]);
      },
      removeEffect: (rack, instance) => {
        calls.removed.push([rack, instance]);
      },
      setEffectBypass: (rack, instance, bypassed) => {
        calls.bypassed.push([rack, instance, bypassed]);
      },
      reorderEffects: (rack, order) => {
        calls.orders.push([rack, [...order]]);
      },
    }),
  );
  instrument.send({ t: "source.add", source: "a", name: "A" });
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  return { instrument, calls, events };
};

const masterOf = (instrument: Instrument): EffectInstanceId[] =>
  instrument.probe().master.effects.map(({ id }) => id);

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("a rack addressed with null", () => {
  it("adds, bypasses, reorders and removes on the master, leaving every source alone", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "effect.add", source: "a", id: "own", effect: "trim" });
    instrument.send({ t: "effect.add", source: null, id: "one", effect: "trim" });
    instrument.send({ t: "effect.add", source: null, id: "two", effect: "trim" });
    instrument.send({ t: "effect.bypass", source: null, instance: "one", bypassed: true });
    instrument.send({ t: "effect.reorder", source: null, instance: "two", index: 0 });
    instrument.send({ t: "effect.remove", source: null, instance: "one" });

    expect(masterOf(instrument)).toEqual(["two"]);
    expect(instrument.probe().sources.a?.effects.map(({ id }) => id)).toEqual(["own"]);
    expect(calls.added).toEqual([
      ["a", "own", "trim"],
      [null, "one", "trim"],
      [null, "two", "trim"],
    ]);
    expect(calls.bypassed).toEqual([[null, "one", true]]);
    expect(calls.orders).toEqual([[null, ["two", "one"]]]);
    expect(calls.removed).toEqual([[null, "one"]]);
    expect(events.filter(({ t }) => t === "effect.added")).toMatchObject([
      { source: "a", instance: "own" },
      { source: null, instance: "one" },
      { source: null, instance: "two" },
    ]);
  });

  it("holds a value on a master instance, and refuses one on the rack itself", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "effect.add", source: null, id: "one", effect: "trim" });
    instrument.send({
      t: "param.set",
      source: null,
      instance: "one",
      param: "trim.gain",
      value: 0.4,
    });
    expect(instanceIn(instrument, null, "one").params["trim.gain"]).toBe(0.4);
    expect(calls.values).toEqual([[null, "one", 0.4]]);
    expect(events.at(-1)).toMatchObject({
      t: "param.changed",
      source: null,
      instance: "one",
      param: "trim.gain",
      value: 0.4,
    });

    // The master holds no parameter of its own, so an address with no instance names nothing:
    // refused on the log rather than written onto it or thrown at whoever sent it.
    const before = events.length;
    expect(() => {
      instrument.send({ t: "param.set", source: null, param: "source.gain", value: 0.5 });
    }).not.toThrow();
    expect(events.slice(before)).toMatchObject([
      { t: "error", detail: "master: the master rack holds no parameter of its own" },
    ]);
    expect(calls.values).toHaveLength(1);
  });

  it("refuses an instance the master does not hold, and one a source holds", () => {
    const { instrument, events } = rackInstrument();
    instrument.send({ t: "effect.add", source: "a", id: "own", effect: "trim" });
    instrument.send({ t: "effect.remove", source: null, instance: "own" });
    expect(events.at(-1)).toMatchObject({ detail: "master: instance is not held: own" });
    instrument.send({
      t: "param.set",
      source: null,
      instance: "own",
      param: "trim.gain",
      value: 1,
    });
    expect(events.at(-1)).toMatchObject({ detail: "master: trim.gain is not on own" });
    expect(instrument.probe().sources.a?.effects.map(({ id }) => id)).toEqual(["own"]);
  });

  it("works with no audio host, so a master rack can be set up under Node", () => {
    const instrument = createInstrument(manualClock());
    instrument.send({ t: "effect.add", source: null, id: "one", effect: "trim" });
    instrument.send({
      t: "param.set",
      source: null,
      instance: "one",
      param: "trim.gain",
      value: 2,
    });
    expect(instanceIn(instrument, null, "one").params["trim.gain"]).toBe(2);
  });
});

describe("a transport command at the master's address", () => {
  it.each([true, false])("is refused on the log the same way, with an engine: %s", (host) => {
    const instrument = createInstrument(manualClock(), host ? () => silentEngine() : undefined);
    const events: Event[] = [];
    instrument.on((event) => {
      events.push(event);
    });
    // The master has a rack and no transport, so a play there names nothing to play.
    // oxlint-disable-next-line no-unsafe-type-assertion -- untyped JSON is the point
    const sent = JSON.parse('{"t":"source.play","source":null}') as Command;
    expect(() => {
      instrument.send(sent);
    }).not.toThrow();
    expect(events).toMatchObject([
      { t: "error", detail: "source.play: the master rack is not a source" },
    ]);
  });
});

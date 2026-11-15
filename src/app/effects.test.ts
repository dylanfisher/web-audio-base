// Every rack operation's pinned success and refusal cases at a source's address, one flat list
// per command (0003). Over the soft cap because the cases share the one recording graph above
// them, and a second file would need a second copy of it.
// oxlint-disable max-lines
import { describe, expect, it } from "vitest";

import type { EffectInstanceId } from "@/audio/effects/contract";
import type { EffectId } from "@/audio/effects/registry";
import type { EffectParamValues } from "@/audio/params";

import { manualClock } from "./clock";
import type { Command, Envelope } from "./commands";
import { silentEngine } from "./engineDouble";
import type { Event } from "./events";
import { createInstrument, type Instrument } from "./facade";
import { instanceIn } from "./rackProbe";

/** What the rack was asked to do, in order: the graph half of every assertion below. */
type RackCalls = {
  added: [instance: EffectInstanceId, effect: EffectId][];
  values: [instance: EffectInstanceId | null, param: string, value: number][];
  bypassed: [instance: EffectInstanceId, bypassed: boolean][];
  removed: EffectInstanceId[];
  orders: EffectInstanceId[][];
};

/** One source, `a`, whose graph records the rack calls it was handed, in order. */
const rackInstrument = (): { instrument: Instrument; calls: RackCalls; events: Event[] } => {
  const calls: RackCalls = { added: [], values: [], bypassed: [], removed: [], orders: [] };
  const instrument = createInstrument(manualClock(), () =>
    silentEngine({
      addEffect: (_source, instance, effect) => {
        calls.added.push([instance, effect]);
        return calls.added.length - 1;
      },
      setParam: (_source, instance, param, value) => {
        calls.values.push([instance, param, value]);
      },
      setEffectBypass: (_source, instance, bypassed) => {
        calls.bypassed.push([instance, bypassed]);
      },
      removeEffect: (_source, instance) => {
        calls.removed.push(instance);
      },
      reorderEffects: (_source, order) => {
        calls.orders.push([...order]);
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

/** One source, `a`, with no audio host at all. */
const silent = (): Instrument => {
  const instrument = createInstrument(manualClock());
  instrument.send({ t: "source.add", source: "a", name: "A" });
  return instrument;
};

/** A graph that refuses one rack call and otherwise does nothing. */
const refusing = (method: "addEffect" | "setEffectBypass" | "removeEffect" | "reorderEffects") => {
  const instrument = createInstrument(manualClock(), () =>
    silentEngine({
      [method]: () => {
        throw new Error(`${method} refused`);
      },
    }),
  );
  instrument.send({ t: "source.add", source: "a", name: "A" });
  return instrument;
};

/** The rack a probe holds, as the pairs every assertion below is about. */
const rackOf = (instrument: Instrument): [EffectInstanceId, EffectId][] =>
  (instrument.probe().sources.a?.effects ?? []).map((entry) => [entry.id, entry.effect]);

const trim = (id: string): Command => ({ t: "effect.add", source: "a", id, effect: "trim" });

// Parsed JSON stands outside the command union on purpose.
// oxlint-disable-next-line no-unsafe-type-assertion
const wire = (json: string) => JSON.parse(json) as Command | Envelope;

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("effect.add", () => {
  it("appends instances in command order without an audio host", () => {
    const instrument = silent();
    const events: Event[] = [];
    instrument.on((event) => {
      events.push(event);
    });

    instrument.send(trim("one"));
    instrument.send(trim("two"));

    expect(rackOf(instrument)).toEqual([
      ["one", "trim"],
      ["two", "trim"],
    ]);
    expect(events).toMatchObject([
      { t: "effect.added", source: "a", instance: "one", effect: "trim", index: 0 },
      { t: "effect.added", source: "a", instance: "two", effect: "trim", index: 1 },
    ]);
  });

  it("holds a value per instance: two trims are two sets of values", () => {
    const { instrument, calls } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("two"));
    instrument.send({
      t: "param.set",
      source: "a",
      instance: "two",
      param: "trim.gain",
      value: 0.5,
    });

    expect(calls.added).toEqual([
      ["one", "trim"],
      ["two", "trim"],
    ]);
    expect(calls.values).toEqual([["two", "trim.gain", 0.5]]);
    expect(instanceIn(instrument, "a", "one").params["trim.gain"]).toBe(1);
    expect(instanceIn(instrument, "a", "two").params["trim.gain"]).toBe(0.5);
  });

  it("builds a fresh instance from its plugin's declared defaults", () => {
    let initial: EffectParamValues | undefined;
    const instrument = createInstrument(manualClock(), () =>
      silentEngine({
        addEffect: (_source, _instance, _effect, values) => {
          initial = values;
          return 0;
        },
      }),
    );
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send(trim("one"));
    expect(initial).toEqual({ "trim.gain": 1 });
    expect(instanceIn(instrument, "a", "one")).toEqual({
      id: "one",
      effect: "trim",
      bypassed: false,
      params: { "trim.gain": 1 },
      automation: {},
      laneBounds: {},
    });
  });

  it("reports a repeated instance id and leaves state and graph unchanged", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("one"));
    expect(calls.added).toHaveLength(1);
    expect(rackOf(instrument)).toEqual([["one", "trim"]]);
    expect(events.at(-1)).toMatchObject({
      t: "error",
      detail: "source a: instance already held: one",
    });
  });

  it("throws for an unknown effect, a missing id or an unknown source, as malformed input", () => {
    const instrument = silent();
    expect(() => {
      instrument.send(wire('{"t":"effect.add","source":"a","id":"one","effect":"nope"}'));
    }).toThrow(/unknown effect: nope/u);
    expect(() => {
      instrument.send(wire('{"t":"effect.add","source":"a","effect":"trim"}'));
    }).toThrow(/effect\.add id is not a non-empty string/u);
    expect(() => {
      instrument.send(wire('{"t":"effect.add","source":"ghost","id":"one","effect":"trim"}'));
    }).toThrow(/unknown source: ghost/u);
    expect(rackOf(instrument)).toEqual([]);
  });

  it("does not commit state or an event when graph construction fails", () => {
    const instrument = refusing("addEffect");
    const before = instrument.ring().length;
    expect(() => {
      instrument.send(trim("one"));
    }).toThrow(/addEffect refused/u);
    expect(rackOf(instrument)).toEqual([]);
    expect(instrument.ring()).toHaveLength(before);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("param.set", () => {
  it("writes a source's own value, clamps it into range and says what was applied", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 99 });
    expect(instrument.probe().sources.a?.params["source.gain"]).toBe(1.5);
    expect(calls.values).toEqual([[null, "source.gain", 1.5]]);
    expect(events).toMatchObject([
      { t: "param.changed", source: "a", param: "source.gain", value: 1.5 },
    ]);
    expect(events[0]).not.toHaveProperty("instance");
  });

  it("lands in the session with no audio host, so a mix can be set up under Node", () => {
    const instrument = silent();
    instrument.send(trim("one"));
    instrument.send({
      t: "param.set",
      source: "a",
      instance: "one",
      param: "trim.gain",
      value: -1,
    });
    expect(instanceIn(instrument, "a", "one").params["trim.gain"]).toBe(0);
  });

  it("refuses a value for a parameter the address cannot reach, and changes nothing", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "param.set", source: "a", param: "trim.gain", value: 0.5 });
    expect(events.at(-1)).toMatchObject({
      t: "error",
      detail: "source a: trim.gain is not on the source",
    });
    instrument.send(trim("one"));
    instrument.send({ t: "param.set", source: "a", instance: "two", param: "trim.gain", value: 1 });
    expect(events.at(-1)).toMatchObject({ detail: "source a: trim.gain is not on two" });
    // The right instance asked for a parameter its effect does not declare is the same refusal.
    instrument.send({
      t: "param.set",
      source: "a",
      instance: "one",
      param: "source.gain",
      value: 1,
    });
    expect(events.at(-1)).toMatchObject({ detail: "source a: source.gain is not on one" });
    expect(calls.values).toEqual([]);
  });

  it("refuses a value that is not a finite number, and an unknown parameter, before the log", () => {
    const { instrument, events } = rackInstrument();
    expect(() => {
      instrument.send(wire('{"t":"param.set","source":"a","param":"source.gain","value":"loud"}'));
    }).toThrow(/param value is not a finite number/u);
    expect(() => {
      instrument.send({ t: "param.set", source: "a", param: "source.gain", value: Number.NaN });
    }).toThrow(/not a finite number/u);
    expect(() => {
      instrument.send(wire('{"t":"param.set","source":"a","param":"nope","value":1}'));
    }).toThrow(/unknown param: nope/u);
    expect(events).toEqual([]);
  });

  it("ends the graph's gesture once, after the whole drag has reached it", () => {
    const sets: number[] = [];
    let ended = 0;
    const instrument = createInstrument(manualClock(), () =>
      silentEngine({
        setParam: (_source, _instance, _param, value) => {
          sets.push(value);
        },
        endGesture: () => {
          ended += 1;
        },
      }),
    );
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send(trim("one"));
    for (const value of [0.25, 0.5, 0.75]) {
      instrument.send({ t: "param.set", source: "a", instance: "one", param: "trim.gain", value });
    }
    expect(sets).toEqual([0.25, 0.5, 0.75]);
    expect(ended).toBe(0);

    instrument.send({ t: "gesture.end" });
    expect(ended).toBe(1);
  });

  it("keeps probes JSON-safe after rack and parameter changes", () => {
    const instrument = silent();
    instrument.send(trim("one"));
    instrument.send({ t: "param.set", source: "a", instance: "one", param: "trim.gain", value: 2 });
    const probe = instrument.probe();
    expect(JSON.parse(JSON.stringify(probe))).toEqual(probe);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("effect.bypass", () => {
  it("keeps a bypassed instance's place in the rack and its values", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("two"));
    instrument.send({ t: "param.set", source: "a", instance: "one", param: "trim.gain", value: 2 });

    instrument.send({ t: "effect.bypass", source: "a", instance: "one", bypassed: true });

    expect(rackOf(instrument)).toEqual([
      ["one", "trim"],
      ["two", "trim"],
    ]);
    expect(instanceIn(instrument, "a", "one")).toMatchObject({
      bypassed: true,
      params: { "trim.gain": 2 },
    });
    expect(instanceIn(instrument, "a", "two").bypassed).toBe(false);
    expect(calls.bypassed).toEqual([["one", true]]);
    expect(events.at(-1)).toMatchObject({
      t: "effect.bypass.changed",
      source: "a",
      instance: "one",
      effect: "trim",
      bypassed: true,
    });
  });

  it("does not commit state or an event when the graph refuses the rewire", () => {
    const instrument = refusing("setEffectBypass");
    instrument.send(trim("one"));
    const before = instrument.ring().length;
    expect(() => {
      instrument.send({ t: "effect.bypass", source: "a", instance: "one", bypassed: true });
    }).toThrow(/setEffectBypass refused/u);
    expect(instanceIn(instrument, "a", "one").bypassed).toBe(false);
    expect(instrument.ring()).toHaveLength(before);
  });

  it("reports an instance that is not in the rack, and is silent on one already there", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "effect.bypass", source: "a", instance: "one", bypassed: true });
    expect(events.at(-1)).toMatchObject({
      t: "error",
      detail: "source a: instance is not held: one",
    });
    instrument.send(trim("one"));
    instrument.send({ t: "effect.bypass", source: "a", instance: "one", bypassed: false });
    expect(calls.bypassed).toEqual([]);
    expect(events.filter(({ t }) => t === "effect.bypass.changed")).toEqual([]);
  });

  it("throws for a bypass flag that is not a boolean, as malformed input", () => {
    const instrument = silent();
    instrument.send(trim("one"));
    expect(() => {
      instrument.send(wire('{"t":"effect.bypass","source":"a","instance":"one","bypassed":"yes"}'));
    }).toThrow(/effect\.bypass bypassed is not a boolean/u);
  });
});

describe("effect.remove", () => {
  it("removes from the rack and the graph, and says where it was", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("two"));
    instrument.send({ t: "param.set", source: "a", instance: "one", param: "trim.gain", value: 2 });

    instrument.send({ t: "effect.remove", source: "a", instance: "two" });

    expect(rackOf(instrument)).toEqual([["one", "trim"]]);
    expect(instanceIn(instrument, "a", "one").params["trim.gain"]).toBe(2);
    expect(calls.removed).toEqual(["two"]);
    expect(events.at(-1)).toMatchObject({
      t: "effect.removed",
      source: "a",
      instance: "two",
      effect: "trim",
      index: 1,
    });
  });

  it("does not commit state when the graph refuses the removal", () => {
    const instrument = refusing("removeEffect");
    instrument.send(trim("one"));
    expect(() => {
      instrument.send({ t: "effect.remove", source: "a", instance: "one" });
    }).toThrow(/removeEffect refused/u);
    expect(rackOf(instrument)).toEqual([["one", "trim"]]);
  });

  it("reports removing an instance that is not in the rack", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send({ t: "effect.remove", source: "a", instance: "two" });
    expect(calls.removed).toEqual([]);
    expect(events.at(-1)).toMatchObject({ detail: "source a: instance is not held: two" });
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("effect.reorder", () => {
  it("moves an instance and hands the graph the resulting order", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("two"));

    instrument.send({ t: "effect.reorder", source: "a", instance: "two", index: 0 });

    expect(rackOf(instrument)).toEqual([
      ["two", "trim"],
      ["one", "trim"],
    ]);
    expect(calls.orders).toEqual([["two", "one"]]);
    expect(events.at(-1)).toMatchObject({
      t: "effect.reordered",
      source: "a",
      instance: "two",
      effect: "trim",
      from: 1,
      to: 0,
    });
  });

  it("clamps an index past the end, and is silent when the instance is already there", () => {
    const { instrument, calls, events } = rackInstrument();
    instrument.send(trim("one"));
    instrument.send(trim("two"));
    instrument.send({ t: "effect.reorder", source: "a", instance: "one", index: 9 });
    instrument.send({ t: "effect.reorder", source: "a", instance: "one", index: 1 });
    expect(rackOf(instrument)).toEqual([
      ["two", "trim"],
      ["one", "trim"],
    ]);
    expect(calls.orders).toEqual([["two", "one"]]);
    expect(events.filter(({ t }) => t === "effect.reordered")).toHaveLength(1);
  });

  it("throws for an index that is not a whole number, as malformed input", () => {
    const instrument = silent();
    instrument.send(trim("one"));
    expect(() => {
      instrument.send(wire('{"t":"effect.reorder","source":"a","instance":"one","index":0.5}'));
    }).toThrow(/effect index is not an integer/u);
  });

  it("does not commit state when the graph refuses the reorder", () => {
    const instrument = refusing("reorderEffects");
    instrument.send(trim("one"));
    instrument.send(trim("two"));
    expect(() => {
      instrument.send({ t: "effect.reorder", source: "a", instance: "two", index: 0 });
    }).toThrow(/reorderEffects refused/u);
    expect(rackOf(instrument)).toEqual([
      ["one", "trim"],
      ["two", "trim"],
    ]);
  });
});

describe("session.silence", () => {
  it("asks the graph to rebuild every rack, and moves nothing in the session", () => {
    let silenced = 0;
    const instrument = createInstrument(manualClock(), () =>
      silentEngine({
        silence: () => {
          silenced += 1;
        },
      }),
    );
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.send(trim("one"));
    const before = JSON.stringify(instrument.state.getState());
    const events: Event[] = [];
    instrument.on((event) => {
      events.push(event);
    });
    instrument.send({ t: "session.silence" });
    expect(silenced).toBe(1);
    expect(JSON.stringify(instrument.state.getState())).toBe(before);
    expect(events).toEqual([]);
    // With no audio host there is nothing ringing, so there is nothing to refuse.
    expect(() => {
      silent().send({ t: "session.silence" });
    }).not.toThrow();
  });
});

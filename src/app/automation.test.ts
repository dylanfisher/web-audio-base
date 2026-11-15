// Command contracts for the automation lane, source-owned and instance-owned side by side: the
// lane, the span it repeats on, and the window it is played inside (0005).
// oxlint-disable max-lines
import { describe, expect, it } from "vitest";

import { MAX_LANE_SPAN, MIN_LANE_SPAN } from "@/lib/automation";
import { sessionSnapshot, validateSession } from "@/state/session";

import type { Engine } from "./audioEngine";
import { manualClock } from "./clock";
import type { Command } from "./commands";
import { silentEngine } from "./engineDouble";
import type { Event } from "./events";
import { createInstrument, type Instrument } from "./facade";
import { instanceIn } from "./rackProbe";

/** A double recording every lane handed to the graph: [rack, instance, param, lane, base]. */
const recording = (scheduled: unknown[][]): Engine =>
  silentEngine({
    setAutomation: (source, instance, param, lane, base) => {
      scheduled.push([source, instance, param, lane, base]);
    },
  });

/** One source, `a`, on the recording double. */
const fixture = () => {
  const scheduled: unknown[][] = [];
  const instrument = createInstrument(manualClock(), () => recording(scheduled));
  instrument.send({ t: "source.add", source: "a", name: "A" });
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  return { instrument, scheduled, events };
};

const lanesOf = (instrument: Instrument) => instrument.probe().sources.a?.automation;
const windowsOf = (instrument: Instrument) => instrument.probe().sources.a?.laneBounds;

const POINTS = [
  { at: 0, value: 0.25 },
  { at: 2, value: 1.25 },
];

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("automation.set", () => {
  it("normalizes a source's lane before the session, the graph and the log hear it", () => {
    const { instrument, scheduled, events } = fixture();
    instrument.send({
      t: "automation.set",
      source: "a",
      param: "source.gain",
      points: [
        { at: 2, value: 2 },
        { at: 1, value: 0.25 },
        { at: 2, value: 0.75 },
      ],
    });
    const expected = [
      { at: 1, value: 0.25 },
      { at: 2, value: 0.75 },
    ];
    expect(lanesOf(instrument)).toEqual({ "source.gain": expected });
    expect(scheduled).toEqual([["a", null, "source.gain", expected, 1]]);
    expect(events).toMatchObject([
      { t: "automation.changed", source: "a", param: "source.gain", points: expected },
    ]);
    expect(events[0]).not.toHaveProperty("instance");
  });

  it("holds an instance's lane on that instance and off its twin, against its own value", () => {
    const { instrument, scheduled } = fixture();
    const points = [{ at: 1, value: 0.5 }];
    instrument.send({ t: "effect.add", source: "a", id: "one", effect: "trim" });
    instrument.send({ t: "effect.add", source: "a", id: "two", effect: "trim" });
    instrument.send({ t: "param.set", source: "a", instance: "two", param: "trim.gain", value: 2 });
    instrument.send({
      t: "automation.set",
      source: "a",
      instance: "two",
      param: "trim.gain",
      points,
    });

    expect(instanceIn(instrument, "a", "one").automation).toEqual({});
    expect(instanceIn(instrument, "a", "two").automation).toEqual({ "trim.gain": points });
    expect(lanesOf(instrument)).toEqual({});
    expect(scheduled).toEqual([["a", "two", "trim.gain", points, 2]]);
    expect(
      sessionSnapshot(instrument.state.getState()).sources.a?.effects.map((e) => e.automation),
    ).toEqual([{}, { "trim.gain": points }]);
  });

  it("holds a lane on a master instance, and refuses the master's own address", () => {
    const { instrument, scheduled, events } = fixture();
    const points = [{ at: 1, value: 0.5 }];
    instrument.send({ t: "effect.add", source: null, id: "bus", effect: "trim" });
    instrument.send({
      t: "automation.set",
      source: null,
      instance: "bus",
      param: "trim.gain",
      points,
    });
    expect(instanceIn(instrument, null, "bus").automation).toEqual({ "trim.gain": points });
    expect(scheduled).toEqual([[null, "bus", "trim.gain", points, 1]]);

    instrument.send({ t: "automation.set", source: null, param: "source.gain", points });
    expect(events.at(-1)).toMatchObject({
      t: "error",
      detail: "master: the master rack holds no parameter of its own",
    });
    expect(scheduled).toHaveLength(1);
  });

  it("takes an instance's lane away with the instance", () => {
    const { instrument } = fixture();
    instrument.send({ t: "effect.add", source: "a", id: "one", effect: "trim" });
    instrument.send({
      t: "automation.set",
      source: "a",
      instance: "one",
      param: "trim.gain",
      points: [{ at: 1, value: 0.5 }],
    });
    instrument.send({ t: "effect.remove", source: "a", instance: "one" });
    instrument.send({ t: "effect.add", source: "a", id: "one", effect: "trim" });
    expect(instanceIn(instrument, "a", "one").automation).toEqual({});
  });

  it("still schedules a bypassed instance, which is out of the path and still bound", () => {
    const { instrument, scheduled } = fixture();
    const points = [{ at: 1, value: 0.5 }];
    instrument.send({ t: "effect.add", source: "a", id: "one", effect: "trim" });
    instrument.send({ t: "effect.bypass", source: "a", instance: "one", bypassed: true });
    instrument.send({
      t: "automation.set",
      source: "a",
      instance: "one",
      param: "trim.gain",
      points,
    });
    expect(scheduled).toEqual([["a", "one", "trim.gain", points, 1]]);
  });

  it("refuses a lane on a parameter the address cannot reach, and changes nothing", () => {
    const { instrument, scheduled, events } = fixture();
    instrument.send({
      t: "automation.set",
      source: "a",
      param: "trim.gain",
      points: [{ at: 1, value: 1 }],
    });
    expect(events.at(-1)).toMatchObject({ detail: "source a: trim.gain is not on the source" });
    expect(scheduled).toEqual([]);
  });

  it("throws for a lane that is not one, before anything moves", () => {
    const { instrument } = fixture();
    expect(() => {
      instrument.send({
        t: "automation.set",
        source: "a",
        param: "source.gain",
        points: [{ at: Number.NaN, value: 1 }],
      });
    }).toThrow(/finite/u);
    expect(() => {
      // oxlint-disable-next-line no-unsafe-type-assertion -- untyped JSON is the point
      const sent = { t: "automation.set", source: "a", param: "nope", points: [] } as unknown;
      // oxlint-disable-next-line no-unsafe-type-assertion -- as above
      instrument.send(sent as Command);
    }).toThrow(/does not support automation: nope/u);
    expect(lanesOf(instrument)).toEqual({});
  });

  it("re-bases a held lane onto the value a knob was just left at", () => {
    const { instrument, scheduled } = fixture();
    const points = [{ at: 3, value: 0.25 }];
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points });
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    expect(scheduled).toEqual([
      ["a", null, "source.gain", points, 1],
      ["a", null, "source.gain", points, 0.5],
    ]);
  });

  it("clears a lane, and its window with it, on an empty set", () => {
    const { instrument, scheduled, events } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: POINTS });
    instrument.send({
      t: "automation.bounds",
      source: "a",
      param: "source.gain",
      bounds: { min: 0.5, max: 1 },
    });
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: [] });
    expect(lanesOf(instrument)).toEqual({});
    expect(windowsOf(instrument)).toEqual({});
    expect(scheduled.at(-1)).toEqual(["a", null, "source.gain", [], 1]);
    expect(events.at(-1)).toMatchObject({ t: "automation.changed", points: [] });
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("automation.span", () => {
  it("scales the lane it names onto the span, in state, graph and log", () => {
    const { instrument, scheduled, events } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: POINTS });
    instrument.send({ t: "automation.span", source: "a", param: "source.gain", span: 1 });
    const stretched = [
      { at: 0, value: 0.25 },
      { at: 1, value: 1.25 },
    ];
    expect(lanesOf(instrument)).toEqual({ "source.gain": stretched });
    expect(scheduled.at(-1)).toEqual(["a", null, "source.gain", stretched, 1]);
    expect(events.at(-1)).toMatchObject({ t: "automation.changed", points: stretched });
  });

  it("stretches the lane on the instance it names and no other", () => {
    const { instrument } = fixture();
    const points = [
      { at: 0, value: 0.25 },
      { at: 2, value: 1 },
    ];
    for (const id of ["one", "two"]) {
      instrument.send({ t: "effect.add", source: "a", id, effect: "trim" });
      instrument.send({
        t: "automation.set",
        source: "a",
        instance: id,
        param: "trim.gain",
        points,
      });
    }
    instrument.send({
      t: "automation.span",
      source: "a",
      instance: "two",
      param: "trim.gain",
      span: 4,
    });
    expect(instanceIn(instrument, "a", "one").automation["trim.gain"]).toEqual(points);
    expect(instanceIn(instrument, "a", "two").automation["trim.gain"]).toEqual([
      { at: 0, value: 0.25 },
      { at: 4, value: 1 },
    ]);
  });

  it("holds the span inside the lengths a lane may have", () => {
    const { instrument } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: POINTS });
    instrument.send({ t: "automation.span", source: "a", param: "source.gain", span: 10_000 });
    expect(lanesOf(instrument)?.["source.gain"]?.at(-1)?.at).toBe(MAX_LANE_SPAN);
    instrument.send({ t: "automation.span", source: "a", param: "source.gain", span: 0.0001 });
    expect(lanesOf(instrument)?.["source.gain"]?.at(-1)?.at).toBe(MIN_LANE_SPAN);
  });

  it("refuses a span that is not a positive length, and a lane that is not there", () => {
    const { instrument } = fixture();
    for (const span of [0, -1, Number.NaN]) {
      expect(() => {
        instrument.send({ t: "automation.span", source: "a", param: "source.gain", span });
      }).toThrow();
    }
    expect(lanesOf(instrument)).toEqual({});
  });

  it("refuses a lane that is not there, and an instance that is not held, on the log", () => {
    const { instrument, scheduled, events } = fixture();
    // Refused rather than inventing a lane: a parameter holding none has no span to stretch.
    instrument.send({ t: "automation.span", source: "a", param: "source.gain", span: 1 });
    instrument.send({
      t: "automation.span",
      source: "a",
      instance: "gone",
      param: "trim.gain",
      span: 1,
    });
    expect(events).toMatchObject([
      { t: "error", detail: "automation.span: source.gain holds no lane on the source" },
      { t: "error", detail: "source a: trim.gain is not on gone" },
    ]);
    expect(scheduled).toEqual([]);
    expect(lanesOf(instrument)).toEqual({});
  });

  it("refuses the master's own address on the log rather than throwing", () => {
    const { instrument, events } = fixture();
    expect(() => {
      instrument.send({ t: "automation.span", source: null, param: "source.gain", span: 2 });
    }).not.toThrow();
    expect(events.at(-1)).toMatchObject({
      t: "error",
      detail: "master: the master rack holds no parameter of its own",
    });
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("automation.bounds", () => {
  const swing = [
    { at: 0, value: 0 },
    { at: 1, value: 1.5 },
  ];
  const window = { min: 0.25, max: 0.75 };

  it("writes and clears the window of the lane it names, on a source and on an instance", () => {
    const { instrument, events } = fixture();
    instrument.send({ t: "effect.add", source: "a", id: "one", effect: "trim" });
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: swing });
    instrument.send({ t: "automation.bounds", source: "a", param: "source.gain", bounds: window });
    instrument.send({
      t: "automation.set",
      source: "a",
      instance: "one",
      param: "trim.gain",
      points: swing,
    });
    instrument.send({
      t: "automation.bounds",
      source: "a",
      instance: "one",
      param: "trim.gain",
      bounds: { min: 0.5, max: 2 },
    });

    expect(windowsOf(instrument)).toEqual({ "source.gain": window });
    expect(windowsOf(instrument)?.["source.gain"]).not.toBe(window);
    expect(instanceIn(instrument, "a", "one").laneBounds).toEqual({
      "trim.gain": { min: 0.5, max: 2 },
    });

    instrument.send({ t: "automation.bounds", source: "a", param: "source.gain", bounds: null });
    expect(windowsOf(instrument)).toEqual({});
    expect(events.filter(({ t }) => t === "automation.bounds.changed")).toMatchObject([
      { source: "a", param: "source.gain", bounds: window },
      { source: "a", instance: "one", param: "trim.gain", bounds: { min: 0.5, max: 2 } },
      { source: "a", param: "source.gain", bounds: null },
    ]);
  });

  it("hands the graph the gesture squeezed into the window, and the session the gesture", () => {
    const { instrument, scheduled } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: swing });
    instrument.send({ t: "automation.bounds", source: "a", param: "source.gain", bounds: window });
    const squeezed = [
      { at: 0, value: 0.25 },
      { at: 1, value: 0.75 },
    ];
    expect(scheduled.at(-1)).toEqual(["a", null, "source.gain", squeezed, 1]);
    expect(lanesOf(instrument)?.["source.gain"]).toEqual(swing);

    // A knob's re-base and a span go through the same window.
    instrument.send({ t: "param.set", source: "a", param: "source.gain", value: 0.5 });
    expect(scheduled.at(-1)).toEqual(["a", null, "source.gain", squeezed, 0.5]);
    instrument.send({ t: "automation.span", source: "a", param: "source.gain", span: 2 });
    expect(scheduled.at(-1)).toEqual([
      "a",
      null,
      "source.gain",
      [
        { at: 0, value: 0.25 },
        { at: 2, value: 0.75 },
      ],
      0.5,
    ]);
  });

  it("refuses a window on a parameter holding no lane, and changes nothing", () => {
    const { instrument, scheduled, events } = fixture();
    instrument.send({ t: "automation.bounds", source: "a", param: "source.gain", bounds: window });
    expect(windowsOf(instrument)).toEqual({});
    expect(scheduled).toEqual([]);
    expect(events).toMatchObject([
      { t: "error", detail: "automation.bounds: source.gain holds no lane on the source" },
    ]);
  });

  it("puts the window's ends in order and holds them inside the parameter's own range", () => {
    const { instrument } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: swing });
    instrument.send({
      t: "automation.bounds",
      source: "a",
      param: "source.gain",
      bounds: { min: 9, max: -2 },
    });
    expect(windowsOf(instrument)).toEqual({ "source.gain": { min: 0, max: 1.5 } });
  });

  it("throws for a window that is not two finite ends", () => {
    const { instrument } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: swing });
    expect(() => {
      instrument.send({
        t: "automation.bounds",
        source: "a",
        param: "source.gain",
        bounds: { min: Number.NaN, max: 1 },
      });
    }).toThrow(/automation bounds min is not a finite number/u);
  });

  it("is durable: the session carries it and takes it back", () => {
    const { instrument } = fixture();
    instrument.send({ t: "automation.set", source: "a", param: "source.gain", points: swing });
    instrument.send({ t: "automation.bounds", source: "a", param: "source.gain", bounds: window });
    const stored = validateSession(
      JSON.parse(JSON.stringify(sessionSnapshot(instrument.state.getState()))),
    );
    expect(stored.sources.a?.laneBounds).toEqual({ "source.gain": window });
  });
});

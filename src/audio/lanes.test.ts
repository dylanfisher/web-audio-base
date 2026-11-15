import { describe, expect, it } from "vitest";

import { MIN_LANE_SPAN } from "@/lib/automation";
import { createLanes, type LaneTarget } from "./lanes";
import { AUTOMATION_HORIZON_SECS, AUTOMATION_REARM_SECS, MAX_AUTOMATION_CYCLES } from "./transport";

type Scheduled = [instance: string | null, param: string, origin: number];

/** A target that records the cycles laid on it and the values handed back, and a moving clock. */
function rig(start: number | null = 0) {
  const scheduled: Scheduled[] = [];
  const set: [instance: string | null, param: string, value: number, when: number][] = [];
  const target: LaneTarget = {
    setAutomation: (instance, param, _lane, _base, origin) => {
      scheduled.push([instance, param, origin]);
    },
    setParam: (instance, param, value, when) => {
      set.push([instance, param, value, when]);
    },
  };
  const clock = { currentTime: 0 };
  // oxlint-disable-next-line no-unsafe-type-assertion -- the lanes read only the clock
  const ctx = clock as unknown as BaseAudioContext;
  const plan = { start };
  const lanes = createLanes(ctx, target, () => plan.start);
  const origins = () => scheduled.map(([, , origin]) => origin);
  return { lanes, scheduled, set, clock, plan, origins };
}

const ONE_SECOND = [
  { at: 0, value: 0 },
  { at: 1, value: 1 },
];

describe("the lane clock", () => {
  it("is frozen while no transport is up, and lays nothing then", () => {
    const { lanes, scheduled, clock, plan } = rig(null);
    clock.currentTime = 3;
    expect(lanes.now()).toBe(0);
    lanes.set(null, "source.gain", ONE_SECOND, 1);
    expect(scheduled).toEqual([]);
    plan.start = 3;
    lanes.release(3);
    lanes.arm();
    // Recorded at 0 on a clock that stood still until 3, so it starts from its own beginning.
    expect(scheduled[0]).toEqual([null, "source.gain", 3]);
  });

  it("never reads behind the transport's start, so a cycle is not laid before it can sound", () => {
    const { lanes, clock, plan } = rig(null);
    plan.start = 2.05;
    lanes.release(2.05);
    clock.currentTime = 2;
    expect(lanes.now()).toBe(2.05);
    clock.currentTime = 2.5;
    expect(lanes.now()).toBe(2.5);
  });

  it("runs from the start where the transport under it never halts", () => {
    const { lanes, clock } = rig(0);
    clock.currentTime = 4;
    expect(lanes.now()).toBe(4);
  });
});

describe("the lane clock over a halt", () => {
  it("carries every lane over a halt, so its phase picks up where the halt froze it", () => {
    const { lanes, clock, plan, origins } = rig(0);
    lanes.set(null, "source.gain", [...ONE_SECOND, { at: 2, value: 0 }], 1);
    clock.currentTime = 1.5;
    // What every halt does: freeze the clock, and give the parameters back to their bases.
    lanes.hold();
    lanes.reset();
    plan.start = null;
    clock.currentTime = 10;
    expect(lanes.now()).toBe(1.5);
    plan.start = 10;
    lanes.release(10);
    clock.currentTime = 10.25;
    const before = origins().length;
    lanes.arm();
    // Frozen half a cycle into the lane's second second, released 8.5s later: the cycle that
    // was under way began at 8.5 on the audio clock and is re-armed there, not at 10.
    expect(origins().slice(before)[0]).toBe(8.5);
  });

  it("holds once, whatever asks first, and refuses a second release", () => {
    const { lanes, clock } = rig(0);
    clock.currentTime = 1;
    lanes.hold(0.5);
    lanes.hold(0.9);
    expect(lanes.now()).toBe(0.5);
    lanes.release(1);
    expect(() => {
      lanes.release(2);
    }).toThrow(/released twice/u);
  });
});

describe("arming lanes", () => {
  it("lays every cycle that begins inside the horizon, once", () => {
    const { lanes, clock, origins } = rig(0);
    lanes.set("t1", "trim.gain", ONE_SECOND, 1);
    expect(origins()).toEqual(
      Array.from({ length: AUTOMATION_HORIZON_SECS + 1 }, (_cycle, index) => index),
    );
    lanes.arm();
    expect(origins()).toHaveLength(AUTOMATION_HORIZON_SECS + 1);
    clock.currentTime = AUTOMATION_REARM_SECS;
    lanes.arm();
    expect(origins().at(-1)).toBe(AUTOMATION_REARM_SECS + AUTOMATION_HORIZON_SECS);
  });

  it("lays a lane that never moved once, and no more", () => {
    const { lanes, origins } = rig(0);
    lanes.set(null, "source.gain", [{ at: 0, value: 0.5 }], 1);
    lanes.arm();
    expect(origins()).toEqual([0]);
  });

  it("caps one arming at the most cycles it may lay", () => {
    const { lanes, origins } = rig(0);
    lanes.set(null, "source.gain", [...ONE_SECOND.slice(0, 1), { at: 0.01, value: 1 }], 1);
    expect(origins()).toHaveLength(MAX_AUTOMATION_CYCLES);
  });
});

describe("re-arming lanes", () => {
  it("keeps the shortest span a lane may be stretched to armed between two ticks", () => {
    expect(MIN_LANE_SPAN).toBeGreaterThanOrEqual(AUTOMATION_REARM_SECS / MAX_AUTOMATION_CYCLES);
  });

  it("keeps the phase of a gesture that arrives again, and starts a new one afresh", () => {
    const { lanes, clock, origins } = rig(0);
    lanes.set(null, "source.gain", ONE_SECOND, 1);
    clock.currentTime = 0.5;
    // Stretched onto two seconds: the same values in order, so the same anchor.
    lanes.set(null, "source.gain", [ONE_SECOND[0]!, { at: 2, value: 1 }], 0.8);
    expect(origins().slice(AUTOMATION_HORIZON_SECS + 1)[0]).toBe(0);
    const before = origins().length;
    lanes.set(null, "source.gain", [ONE_SECOND[0]!, { at: 1, value: 0.3 }], 0.8);
    expect(origins()[before]).toBe(0.5);
  });

  it("lets a lane go to its manual value at once when it is emptied", () => {
    const { lanes, set, clock } = rig(null);
    lanes.set(null, "source.gain", ONE_SECOND, 1);
    clock.currentTime = 2;
    lanes.set(null, "source.gain", [], 0.7);
    expect(set).toEqual([[null, "source.gain", 0.7, 2]]);
    expect(lanes.size()).toBe(0);
  });
});

describe("letting lanes go", () => {
  it("hands every lane back to its manual value on a reset, and arms it afresh after", () => {
    const { lanes, set, origins } = rig(0);
    lanes.set("t1", "trim.gain", ONE_SECOND, 0.4);
    lanes.reset();
    expect(set).toEqual([["t1", "trim.gain", 0.4, 0]]);
    const before = origins().length;
    lanes.arm();
    expect(origins().length).toBeGreaterThan(before);
  });

  it("forgets every lane of an instance that has gone, and only those", () => {
    const { lanes } = rig(null);
    lanes.set("t1", "trim.gain", ONE_SECOND, 1);
    lanes.set("t2", "trim.gain", ONE_SECOND, 1);
    lanes.set(null, "source.gain", ONE_SECOND, 1);
    lanes.forget("t1");
    expect(lanes.size()).toBe(2);
    lanes.clear();
    expect(lanes.size()).toBe(0);
  });
});

describe("reading where the lanes stand", () => {
  it("writes each lane's phase into a map it refills, pruning a lane that has gone", () => {
    const { lanes, clock } = rig(0);
    lanes.set("t1", "trim.gain", [...ONE_SECOND, { at: 2, value: 0 }], 1);
    lanes.set(null, "source.gain", [{ at: 0, value: 0.5 }], 1);
    clock.currentTime = 2.5;
    const out = new Map<string, number>();
    lanes.peek(out);
    expect([...out.values()]).toEqual([0.5, 0]);
    lanes.forget("t1");
    lanes.peek(out);
    expect([...out.values()]).toEqual([0]);
  });
});

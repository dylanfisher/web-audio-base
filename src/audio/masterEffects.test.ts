import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createEffectRack } from "./effects/rack";
import { fakeContext, required } from "./effects/rackFake";
import { createMasterEffects } from "./masterEffects";
import { effectParamDefaults, paramKey } from "./params";
import { PARAM_RAMP_SECS } from "./ramp";
import { AUTOMATION_HORIZON_SECS, AUTOMATION_REARM_SECS } from "./transport";

const TICK_MS = AUTOMATION_REARM_SECS * 1000;

const ONE_SECOND = [
  { at: 0, value: 0 },
  { at: 1, value: 1 },
];

/** The master's rack over a fake context holding one trim, whose gain is the fake's gain 1. */
function rig() {
  const fake = fakeContext();
  const master = createMasterEffects(
    fake.context,
    createEffectRack(fake.context, fake.node("limiter")),
  );
  master.addEffect("t1", "trim", effectParamDefaults("trim"));
  const trim = required(fake.gains, 1).gain;
  // The clock, and the state a closed render reaches: the two fields this module reads.
  const state = { value: "running" as AudioContextState };
  Object.defineProperty(fake.context, "state", { get: () => state.value });
  return { ...fake, master, trim, state };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the master's rack", () => {
  it("moves an instance's value at the clock, and refuses a parameter no instance owns", () => {
    const { master, trim, now } = rig();
    now(3);
    master.setParam("t1", "trim.gain", 0.5);
    expect(trim.ramps).toEqual([[0.5, 3 + PARAM_RAMP_SECS]]);
    expect(() => {
      master.setParam("t1", "source.gain", 0.5);
    }).toThrow(/names no instance/u);
  });

  it("holds, bypasses, reorders and removes instances through the one rack", () => {
    const { master } = rig();
    master.addEffect("t2", "trim", effectParamDefaults("trim"));
    master.reorderEffects(["t2", "t1"]);
    master.setEffectBypass("t2", true);
    expect(master.held()).toEqual(["t2", "t1"]);
    master.removeEffect("t2");
    expect(master.held()).toEqual(["t1"]);
  });
});

describe("the clock the master's lanes ride", () => {
  it("is the context's, running from the start: a lane lays its horizon at once", () => {
    const { master, trim } = rig();
    master.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    // Each cycle ends on its last point, so the last ramp is the end of the horizon's last cycle.
    expect(trim.ramps.at(-1)).toEqual([1, AUTOMATION_HORIZON_SECS + 1]);
  });

  it("re-arms on a tick while a lane is held, and stops ticking when the last one goes", () => {
    const { master, trim, now } = rig();
    expect(vi.getTimerCount()).toBe(0);
    master.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    expect(vi.getTimerCount()).toBe(1);
    now(AUTOMATION_REARM_SECS);
    vi.advanceTimersByTime(TICK_MS);
    expect(trim.ramps.at(-1)).toEqual([1, AUTOMATION_REARM_SECS + AUTOMATION_HORIZON_SECS + 1]);
    master.setAutomation("t1", "trim.gain", [], 0.6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms on demand for a host that runs no interval, the same way the tick does", () => {
    const { master, trim, now } = rig();
    master.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    now(AUTOMATION_REARM_SECS);
    master.armAutomation();
    expect(trim.ramps.at(-1)).toEqual([1, AUTOMATION_REARM_SECS + AUTOMATION_HORIZON_SECS + 1]);
  });
});

describe("the master's lane tick", () => {
  it("forgets an instance's lanes with it, and stops ticking for them", () => {
    const { master } = rig();
    master.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    master.removeEffect("t1");
    expect(vi.getTimerCount()).toBe(0);
    const phases = new Map<string, number>();
    master.peekLanes(phases);
    expect(phases.size).toBe(0);
  });

  it("stops itself on a context that has closed", () => {
    const { master, state } = rig();
    master.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    state.value = "closed";
    vi.advanceTimersByTime(TICK_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reads where each lane stands, keyed by instance and parameter", () => {
    const { master, now } = rig();
    master.setAutomation("t1", "trim.gain", [...ONE_SECOND, { at: 2, value: 0 }], 1);
    now(2.5);
    const phases = new Map<string, number>();
    master.peekLanes(phases);
    expect([...phases]).toEqual([[paramKey("t1", "trim.gain"), 0.5]]);
  });
});

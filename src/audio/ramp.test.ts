import { describe, expect, it } from "vitest";

import {
  bindParam,
  LANE_SEAM_SECS,
  PARAM_RAMP_SECS,
  rampTo,
  SAME_GESTURE_GAP_SECS,
  scheduleAutomation,
} from "./ramp";

type Call = [name: string, ...args: number[]];

/** An AudioParam that records every scheduling call, in order, and holds a settable value. */
function recordingParam(value = 0, withHold = true) {
  const calls: Call[] = [];
  const param = {
    value,
    cancelScheduledValues: (when: number) => calls.push(["cancel", when]),
    setValueAtTime: (to: number, when: number) => calls.push(["set", to, when]),
    linearRampToValueAtTime: (to: number, when: number) => calls.push(["ramp", to, when]),
    ...(withHold ? { cancelAndHoldAtTime: (when: number) => calls.push(["hold", when]) } : {}),
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- only the scheduling surface is exercised
  return { param: param as unknown as AudioParam, calls };
}

describe("rampTo", () => {
  it("pins the value the parameter reads now, then ramps to the target", () => {
    const { param, calls } = recordingParam(0.4);
    rampTo(param, 1, 2);
    expect(calls).toEqual([
      ["cancel", 2],
      ["set", 0.4, 2],
      ["ramp", 1, 2 + PARAM_RAMP_SECS],
    ]);
  });
});

describe("bindParam", () => {
  it("writes the initial value straight onto the param", () => {
    const { param, calls } = recordingParam();
    bindParam(param).initialize(0.7);
    expect(param.value).toBe(0.7);
    expect(calls).toEqual([]);
  });

  it("ramps a lone move over the immediate ramp and a joined one over the gap", () => {
    const { param, calls } = recordingParam();
    const binding = bindParam(param);
    binding.set(0.2, 1);
    binding.set(0.3, 1.004);
    binding.set(0.4, 1.004);
    binding.set(0.5, 1.004 + SAME_GESTURE_GAP_SECS + 0.01);
    const ramps = calls.filter(([name]) => name === "ramp").map(([, , when]) => when);
    expect(ramps[0]).toBeCloseTo(1 + PARAM_RAMP_SECS);
    // A 4ms gap is shorter than the immediate ramp and still ramps over 4ms.
    expect(ramps[1]).toBeCloseTo(1.008);
    // Two moves at one instant have no gap to ramp over.
    expect(ramps[2]).toBeCloseTo(1.004 + PARAM_RAMP_SECS);
    // Past the gesture gap a move stands alone again.
    expect(ramps[3]).toBeCloseTo(1.004 + SAME_GESTURE_GAP_SECS + 0.01 + PARAM_RAMP_SECS);
  });
});

describe("scheduleAutomation", () => {
  it("releases an empty lane to the manual value from the origin on", () => {
    const { param, calls } = recordingParam(0.9);
    scheduleAutomation(param, [], 0.5, 3, 1);
    expect(calls).toEqual([
      ["cancel", 3],
      ["set", 0.5, 3],
    ]);
  });

  it("holds on the audio thread for a cycle still to come, and joins across the seam", () => {
    const { param, calls } = recordingParam(0.9);
    const lane = [
      { at: 0, value: 0.2 },
      { at: 1, value: 0.8 },
    ];
    scheduleAutomation(param, lane, 0.5, 4, 1);
    expect(calls).toEqual([
      ["hold", 4],
      ["ramp", 0.2, 4 + LANE_SEAM_SECS],
      ["ramp", 0.8, 5],
    ]);
  });

  it("pins by hand for a cycle the clock is already inside", () => {
    const { param, calls } = recordingParam(0.9);
    scheduleAutomation(param, [{ at: 0, value: 0.2 }], 0.5, 1, 2);
    expect(calls.slice(0, 2)).toEqual([
      ["cancel", 1],
      ["set", 0.9, 1],
    ]);
  });

  it("pins by hand where the browser has no cancel-and-hold", () => {
    const { param, calls } = recordingParam(0.9, false);
    scheduleAutomation(param, [{ at: 0, value: 0.2 }], 0.5, 4, 1);
    expect(calls[0]).toEqual(["cancel", 4]);
  });

  it("holds the base and steps for a lane that starts late, with a seam no wider than the gap", () => {
    const { param, calls } = recordingParam(0.9);
    scheduleAutomation(param, [{ at: 0.002, value: 0.2 }], 0.5, 4, 1);
    expect(calls).toEqual([
      ["hold", 4],
      ["ramp", 0.5, 4.001],
      ["set", 0.2, 4.002],
    ]);
  });
});

import { describe, expect, it } from "vitest";

import { PARAM_RAMP_SECS } from "@/audio/ramp";
import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import { asFakeNode, fakeContext, required } from "./rackFake";
import { trimEffect } from "./trim";

describe("the trim effect", () => {
  it("declares one linear-laned gain from nothing to double, at unity", () => {
    expect(trimEffect.id).toBe("trim");
    expect(trimEffect.label).toBe("Trim");
    expect(trimEffect.params).toEqual([
      expect.objectContaining({
        id: "trim.gain",
        label: "Trim",
        min: 0,
        max: 2,
        default: 1,
        automation: "linear",
      }),
    ]);
  });

  it("remembers nothing, so it settles at the floor", () => {
    expect(trimEffect.settle({ "trim.gain": 2 })).toBe(SETTLE_FLOOR_SECS);
  });

  it("builds one gain node, both its input and output, at the value handed in", () => {
    const { context, gains } = fakeContext();
    const instance = trimEffect.build(context, { "trim.gain": 0.5 });
    expect(gains).toHaveLength(1);
    const gain = required(gains, 0);
    expect(asFakeNode(instance.input)).toBe(gain);
    expect(asFakeNode(instance.output)).toBe(gain);
    expect(gain.gain.value).toBe(0.5);
  });

  it("moves and automates the one AudioParam it built", () => {
    const { context, gains } = fakeContext();
    const instance = trimEffect.build(context, { "trim.gain": 1 });
    const gain = required(gains, 0);
    instance.setParam("trim.gain", 1.5, 2);
    expect(gain.gain.ramps).toEqual([[1.5, 2 + PARAM_RAMP_SECS]]);
    expect(instance.automationTarget?.("trim.gain")).toBe(gain.gain);
  });

  it("lets go of everything on dispose", () => {
    const { context, gains, node } = fakeContext();
    const instance = trimEffect.build(context, { "trim.gain": 1 });
    instance.output.connect(node("destination"));
    instance.dispose();
    expect(required(gains, 0).connections.size).toBe(0);
  });
});

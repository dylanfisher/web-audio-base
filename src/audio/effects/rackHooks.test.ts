// The optional halves of an instance a rack has to carry for the effects a clone adds: a rebuild
// paid at the gesture end, a meter, and a plugin that binds no lane. The one shipped effect has
// none of them, so each case uses a throwaway plugin defined here.
import { describe, expect, it } from "vitest";

import { effectParamDefaults } from "@/audio/params";
import { PARAM_RAMP_SECS } from "@/audio/ramp";
import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import type { Effect } from "./contract";
import { createEffectRack } from "./rack";
import { fakeContext, required } from "./rackFake";
import { effectById } from "./registry";

const trim = effectById("trim");
const TRIM = effectParamDefaults("trim");

/** A rack over a fresh fake context, and the gains it records (the rack's own input is 0). */
function rig() {
  const { context, gains, node } = fakeContext();
  return { rack: createEffectRack(context, node("destination")), gains };
}

/**
 * A plugin whose parameter is a rebuild, counting the rebuilds it is asked for. It borrows
 * `trim.gain` as its parameter id only because `setParam` is typed by the registry's union; it is
 * never registered.
 */
function rebuilder(withEndGesture = true) {
  const built: number[] = [];
  const plugin: Effect = {
    id: "rebuilder",
    label: "Rebuilder",
    settle: () => SETTLE_FLOOR_SECS,
    params: [
      { id: "trim.gain", label: "Size", min: 0, max: 2, default: 1, precision: 2, rebuild: true },
    ],
    build: (ctx) => {
      const gain = ctx.createGain();
      let size = 1;
      return {
        input: gain,
        output: gain,
        setParam: (_param, value) => {
          size = value;
        },
        ...(withEndGesture
          ? {
              endGesture: () => {
                built.push(size);
              },
            }
          : {}),
        dispose: () => {
          gain.disconnect();
        },
      };
    },
  };
  return { plugin, built };
}

/** A plugin with a reading, set from outside the way a node's own measurement would move. */
function metered() {
  const reading = { value: -6 };
  const plugin: Effect = {
    id: "metered",
    label: "Metered",
    settle: () => SETTLE_FLOOR_SECS,
    params: [],
    build: (ctx) => {
      const gain = ctx.createGain();
      return {
        input: gain,
        output: gain,
        setParam: () => {},
        meter: () => reading.value,
        dispose: () => {
          gain.disconnect();
        },
      };
    },
  };
  return { plugin, reading };
}

describe("a plugin that binds no lane", () => {
  it("throws for a lane on a plugin that binds no target", () => {
    const { rack } = rig();
    rack.add("r1", rebuilder().plugin, TRIM);
    expect(() => {
      rack.automationTarget("r1", "trim.gain");
    }).toThrow(/binds no automation target/u);
  });
});

describe("a rebuild in the rack", () => {
  it("builds the first move of a run, then once more at the gesture end", () => {
    const { rack } = rig();
    const { plugin, built } = rebuilder();
    rack.add("r1", plugin, TRIM);
    // The first move continues nothing, so it is heard where it is made.
    rack.setParam("r1", "trim.gain", 0.2, 1);
    expect(built).toEqual([0.2]);
    // The same hand on the same knob owes the rebuild instead of paying it per move.
    rack.setParam("r1", "trim.gain", 0.4, 1);
    rack.setParam("r1", "trim.gain", 0.6, 1);
    expect(built).toEqual([0.2]);
    rack.endGesture();
    expect(built).toEqual([0.2, 0.6]);
    // A gesture end that owes nothing builds nothing.
    rack.endGesture();
    expect(built).toEqual([0.2, 0.6]);
    // After the end, the next move continues nothing again.
    rack.setParam("r1", "trim.gain", 0.8, 2);
    expect(built).toEqual([0.2, 0.6, 0.8]);
  });

  it("owes nothing to an instance that has been removed", () => {
    const { rack } = rig();
    const { plugin, built } = rebuilder();
    rack.add("r1", plugin, TRIM);
    rack.setParam("r1", "trim.gain", 0.2, 1);
    rack.setParam("r1", "trim.gain", 0.4, 1);
    rack.remove("r1");
    rack.endGesture();
    expect(built).toEqual([0.2]);
  });

  it("leaves a move on a parameter that is not a rebuild unbuilt", () => {
    const { rack, gains } = rig();
    rack.add("t1", trim, TRIM);
    rack.setParam("t1", "trim.gain", 0.2, 1);
    rack.endGesture();
    expect(required(gains, 1).gain.ramps).toEqual([[0.2, 1 + PARAM_RAMP_SECS]]);
  });

  it("throws for a plugin that declares a rebuild and binds no endGesture", () => {
    const { rack } = rig();
    rack.add("r1", rebuilder(false).plugin, TRIM);
    expect(() => {
      rack.setParam("r1", "trim.gain", 0.2, 1);
    }).toThrow(/binds no endGesture: r1/u);
  });
});

describe("meters in the rack", () => {
  it("reports each running instance that has a reading, into a map it refills", () => {
    const { rack } = rig();
    const one = metered();
    const two = metered();
    rack.add("m1", one.plugin, {});
    rack.add("m2", two.plugin, {});
    // An entry that meters nothing is absent rather than zero.
    rack.add("t1", trim, TRIM);
    const meters = new Map<string, number>();
    two.reading.value = -18;
    rack.meters(meters);
    expect([...meters]).toEqual([
      ["m1", -6],
      ["m2", -18],
    ]);
    // A bypassed instance is not processed, so its last reading is not what it is doing now.
    rack.setBypass("m2", true);
    rack.meters(meters);
    expect([...meters.keys()]).toEqual(["m1"]);
    rack.setBypass("m2", false);
    two.reading.value = -2;
    rack.remove("m1");
    rack.meters(meters);
    expect([...meters]).toEqual([["m2", -2]]);
  });
});

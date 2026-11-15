// The rewiring matrix, asserted on the edges the fake context records. The refused-rewire path
// uses a throwaway plugin defined here, since the one shipped effect never refuses; the rebuild
// and meter paths are ./rackHooks.test.ts.
import { describe, expect, it } from "vitest";

import { effectParamDefaults } from "@/audio/params";
import { PARAM_RAMP_SECS } from "@/audio/ramp";
import { SETTLE_FLOOR_SECS } from "@/lib/settle";
import type { Effect } from "./contract";
import { createEffectRack } from "./rack";
import { asFakeNode, fakeContext, type FakeNode, required } from "./rackFake";
import { effectById } from "./registry";

const trim = effectById("trim");
const TRIM = effectParamDefaults("trim");

/** Where a node connects to, in the order its edges were made. */
const edges = (node: AudioNode | FakeNode): FakeNode[] => [
  ...("connections" in node ? node : asFakeNode(node)).connections,
];

/** A rack over a fresh fake context, and its destination. The rack's own input is gain 0. */
function rig() {
  const fake = fakeContext();
  const destination = fake.node("destination");
  const rack = createEffectRack(fake.context, destination);
  return { ...fake, destination, rack };
}

/**
 * A plugin whose output, once armed, refuses to connect to the one node it is handed, standing in
 * for any rewire the graph turns down. Armed, it may be anywhere in the rack but last, so a case
 * makes a rewire fail by moving it there.
 */
function picky(refused: AudioNode) {
  const disposed: string[] = [];
  const armed = { on: false };
  const plugin: Effect = {
    id: "picky",
    label: "Picky",
    settle: () => SETTLE_FLOOR_SECS,
    params: [],
    build: (ctx) => {
      const gain = ctx.createGain();
      const connect = gain.connect.bind(gain);
      Object.assign(gain, {
        connect: (to: AudioNode) => {
          if (armed.on && to === refused) throw new Error("refused");
          return connect(to);
        },
      });
      return {
        input: gain,
        output: gain,
        setParam: () => {},
        dispose: () => {
          disposed.push("picky");
          gain.disconnect();
        },
      };
    },
  };
  return { plugin, disposed, armed };
}

describe("effect rack", () => {
  it("connects straight through while it holds nothing", () => {
    const { rack, destination } = rig();
    expect(edges(rack.input)).toEqual([destination]);
    expect(rack.held()).toEqual([]);
  });

  it("connects active effects in insertion order", () => {
    const { rack, gains, destination } = rig();
    expect(rack.add("t1", trim, TRIM)).toBe(0);
    expect(rack.add("t2", trim, TRIM)).toBe(1);
    const [first, second] = [required(gains, 1), required(gains, 2)];
    expect(edges(rack.input)).toEqual([first]);
    expect(edges(first)).toEqual([second]);
    expect(edges(second)).toEqual([destination]);
    expect(rack.held()).toEqual(["t1", "t2"]);
  });

  it("refuses a second instance under an id it already holds", () => {
    const { rack } = rig();
    rack.add("t1", trim, TRIM);
    expect(() => rack.add("t1", trim, TRIM)).toThrow(/already held: t1/u);
  });

  it("routes a move to the named instance and leaves the other alone", () => {
    const { rack, gains } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    rack.setParam("t2", "trim.gain", 0.5, 3);
    expect(required(gains, 1).gain.ramps).toEqual([]);
    expect(required(gains, 2).gain.ramps).toEqual([[0.5, 3 + PARAM_RAMP_SECS]]);
  });
});

describe("lanes in the rack", () => {
  it("hands out the bound AudioParam a lane is scheduled onto, bypassed or not", () => {
    const { rack, gains } = rig();
    rack.add("t1", trim, TRIM);
    expect(rack.automationTarget("t1", "trim.gain")).toBe(required(gains, 1).gain);
    // A bypassed effect keeps its nodes, so its lane keeps a target to run against.
    rack.setBypass("t1", true);
    expect(rack.automationTarget("t1", "trim.gain")).toBe(required(gains, 1).gain);
    rack.setAutomation("t1", "trim.gain", [{ at: 0, value: 0.2 }], 1, 2, 0);
    expect(required(gains, 1).gain.ramps.at(-1)?.[0]).toBe(0.2);
    rack.remove("t1");
    expect(() => {
      rack.automationTarget("t1", "trim.gain");
    }).toThrow(/effect instance is not held/u);
  });
});

// The rewiring matrix: one case per operation against the same two-instance rack, each a few
// lines; splitting it would separate the operations whose edges it compares.
// oxlint-disable-next-line max-lines-per-function
describe("effect rack rewiring", () => {
  it("routes around a bypassed effect while keeping its instance parameterised", () => {
    const { rack, gains, destination } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    const [first, second] = [required(gains, 1), required(gains, 2)];

    rack.setBypass("t1", true);
    expect(edges(rack.input)).toEqual([second]);
    expect(edges(first)).toEqual([]);
    expect(edges(second)).toEqual([destination]);
    // The instance is still there, so a move made while bypassed is the value it comes back at.
    rack.setParam("t1", "trim.gain", 0.5, 1);
    expect(first.gain.ramps).toEqual([[0.5, 1 + PARAM_RAMP_SECS]]);

    rack.setBypass("t1", true);
    expect(edges(rack.input)).toEqual([second]);
    rack.setBypass("t1", false);
    expect(edges(rack.input)).toEqual([first]);
    expect(edges(first)).toEqual([second]);
  });

  it("rewires around a removed effect, leaves the rest in order and disposes it", () => {
    const { rack, gains, destination } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    rack.remove("t1");
    expect(edges(rack.input)).toEqual([required(gains, 2)]);
    expect(edges(required(gains, 2))).toEqual([destination]);
    expect(edges(required(gains, 1))).toEqual([]);
    expect(rack.held()).toEqual(["t2"]);
    expect(() => {
      rack.setParam("t1", "trim.gain", 0.25, 2);
    }).toThrow(/effect instance is not held: t1/u);
  });

  it("connects a reordered rack in the requested signal order", () => {
    const { rack, gains, destination } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    rack.reorder(["t2", "t1"]);
    const [first, second] = [required(gains, 1), required(gains, 2)];
    expect(edges(rack.input)).toEqual([second]);
    expect(edges(second)).toEqual([first]);
    expect(edges(first)).toEqual([destination]);
    expect(rack.held()).toEqual(["t2", "t1"]);
  });

  it("removes an effect from a rack that is holding another one bypassed", () => {
    const { rack, gains, destination } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    rack.setBypass("t2", true);
    rack.remove("t1");
    // Nothing is left in the path, but the bypassed one is still built and still bound.
    expect(edges(rack.input)).toEqual([destination]);
    rack.setParam("t2", "trim.gain", 0.4, 1);
    expect(required(gains, 2).gain.ramps).toEqual([[0.4, 1 + PARAM_RAMP_SECS]]);
    rack.setBypass("t2", false);
    expect(edges(rack.input)).toEqual([required(gains, 2)]);
    expect(edges(required(gains, 2))).toEqual([destination]);
  });

  it("reorders a rack around an effect that is bypassed", () => {
    const { rack, gains, destination } = rig();
    rack.add("t1", trim, TRIM);
    rack.add("t2", trim, TRIM);
    rack.setBypass("t1", true);
    rack.reorder(["t2", "t1"]);
    const [first, second] = [required(gains, 1), required(gains, 2)];
    expect(edges(rack.input)).toEqual([second]);
    expect(edges(second)).toEqual([destination]);
    // Unbypassing takes the place the reorder gave it, not the one it was added at.
    rack.setBypass("t1", false);
    expect(edges(second)).toEqual([first]);
    expect(edges(first)).toEqual([destination]);
  });

  it("refuses to operate on an effect the rack does not hold, or an order that is not its own", () => {
    const { rack } = rig();
    rack.add("t1", trim, TRIM);
    expect(() => {
      rack.setBypass("t9", true);
    }).toThrow(/effect instance is not held: t9/u);
    expect(() => {
      rack.remove("t9");
    }).toThrow(/effect instance is not held: t9/u);
    expect(() => {
      rack.reorder(["t1", "t9"]);
    }).toThrow(/not a permutation/u);
    expect(() => {
      rack.reorder(["t1", "t1"]);
    }).toThrow(/not a permutation/u);
    expect(() => {
      rack.reorder([]);
    }).toThrow(/not a permutation/u);
  });

  it("disposes every instance and lets go of everything", () => {
    const { rack, gains } = rig();
    rack.add("t1", trim, TRIM);
    rack.dispose();
    expect(edges(rack.input)).toEqual([]);
    expect(edges(required(gains, 1))).toEqual([]);
    expect(rack.held()).toEqual([]);
  });
});

describe("a rewire the graph refuses", () => {
  it("puts the rack back the way it was and disposes nothing it still holds", () => {
    const { rack, gains, destination } = rig();
    const { plugin, disposed, armed } = picky(destination);
    rack.add("p1", plugin, {});
    rack.add("t1", trim, TRIM);
    armed.on = true;
    const [fussy, last] = [required(gains, 1), required(gains, 2)];
    const wired = () => [edges(rack.input), edges(fussy), edges(last)];
    const before = wired();
    expect(before).toEqual([[fussy], [last], [destination]]);

    expect(() => {
      rack.reorder(["t1", "p1"]);
    }).toThrow(/refused/u);
    expect(rack.held()).toEqual(["p1", "t1"]);
    expect(wired()).toEqual(before);

    expect(() => {
      rack.setBypass("t1", true);
    }).toThrow(/refused/u);
    expect(wired()).toEqual(before);

    expect(() => {
      rack.remove("t1");
    }).toThrow(/refused/u);
    expect(rack.held()).toEqual(["p1", "t1"]);
    expect(wired()).toEqual(before);
    expect(disposed).toEqual([]);
  });

  it("disposes an instance it could not add, and keeps the rest wired", () => {
    const { rack, gains, destination } = rig();
    const { plugin, disposed, armed } = picky(destination);
    armed.on = true;
    rack.add("t1", trim, TRIM);
    expect(() => rack.add("p1", plugin, {})).toThrow(/refused/u);
    expect(disposed).toEqual(["picky"]);
    expect(rack.held()).toEqual(["t1"]);
    expect(edges(rack.input)).toEqual([required(gains, 1)]);
    expect(edges(required(gains, 1))).toEqual([destination]);
  });
});

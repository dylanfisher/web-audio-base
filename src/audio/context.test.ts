/**
 * @role What the master bus does to everything that lands in it: the order it runs in, where the
 *   meter is tapped, and the ceiling the output cannot pass.
 * @instead The live AudioContext itself → src/audio/context.ts, which no fake stands in for.
 */
import { describe, expect, it } from "vitest";

import { METER_WINDOW } from "./chain";
import { createMasterBus, emptyMasterPeek, SOFT_CLIP_CEILING } from "./context";
import { effectParamDefaults } from "./params";

/** What each analyser reports, so the two channels are told apart by what comes back. */
const CHANNEL_PEAKS = [0.5, 0.75];

type Edge = [from: string, to: string, channel?: number];

/**
 * The gains the bus builds, in the order it builds them: what every source lands in, the sum the
 * master rack hands back, the rack's own input between the two, and an instance's.
 */
const GAIN_NAMES = ["input", "summed", "rack", "trim"] as const;

const param = () => ({ value: 0 });

/** Only the factories the master bus reaches for, each recording the edges it is wired into. */
// A stub of the context: one factory per node the bus reaches for, each recording into the lists
// returned below. Splitting it would scatter one fake across helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
function fakeContext(
  fill: (channel: number, at: number) => number = (channel) => CHANNEL_PEAKS[channel] ?? 0,
) {
  const edges: Edge[] = [];
  const windows: number[] = [];
  const shapers: { curve: Float32Array | null; oversample: string }[] = [];
  let analysers = 0;
  let gains = 0;

  const node = (name: string) => {
    const made = {
      name,
      connect: (to: { name: string }, channel?: number) => {
        edges.push(channel === undefined ? [name, to.name] : [name, to.name, channel]);
        return to;
      },
      // Every edge this node made goes; the rack rewires by disconnecting whole nodes.
      disconnect: () => {
        for (let at = edges.length - 1; at >= 0; at--)
          if (edges[at]?.[0] === name) edges.splice(at, 1);
      },
    };
    return made;
  };

  const context = {
    currentTime: 0,
    destination: node("destination"),
    createGain: () =>
      Object.assign(node(GAIN_NAMES[gains++] ?? `gain-${gains}`), { gain: param() }),
    createDynamicsCompressor: () =>
      Object.assign(node("limiter"), {
        threshold: param(),
        knee: param(),
        ratio: param(),
        attack: param(),
        release: param(),
      }),
    createWaveShaper: () => {
      const shaper = Object.assign(node("clip"), {
        curve: null as Float32Array | null,
        oversample: "none",
      });
      shapers.push(shaper);
      return shaper;
    },
    createChannelSplitter: () => node("splitter"),
    createAnalyser: () => {
      const index = analysers++;
      return Object.assign(node(`analyser-${index}`), {
        fftSize: 0,
        getFloatTimeDomainData: (out: Float32Array) => {
          windows.push(out.length);
          for (let at = 0; at < out.length; at++) out[at] = fill(index, at);
        },
      });
    },
  };

  return {
    // oxlint-disable-next-line no-unsafe-type-assertion -- the bus uses only the factories above
    context: context as unknown as BaseAudioContext,
    edges,
    windows,
    shapers,
  };
}

const asSet = (edges: Edge[]) => new Set(edges.map(String));

describe("the master bus", () => {
  it("runs the sum through the master rack, the limiter and the clip, metering before both", () => {
    const { context, edges, windows } = fakeContext();
    const bus = createMasterBus(context);
    // As a set: which node feeds which is the claim, not the order the connections were issued.
    expect(asSet(edges)).toEqual(
      asSet([
        ["input", "rack"],
        ["rack", "summed"],
        ["summed", "limiter"],
        ["limiter", "clip"],
        ["clip", "destination"],
        // The tap on the sum the rack hands back, before the ceiling: a master effect can make the
        // output too hot, and saying so is the one thing this meter is for.
        ["summed", "splitter"],
        ["splitter", "analyser-0", 0],
        ["splitter", "analyser-1", 1],
      ]),
    );
    // And an instance on the master sits between the input and the sum.
    bus.effects.addEffect("t1", "trim", effectParamDefaults("trim"));
    expect(edges).toContainEqual(["rack", "trim"]);
    expect(edges).toContainEqual(["trim", "summed"]);
    expect(edges).not.toContainEqual(["rack", "summed"]);

    // The split is discrete: each channel reads its own window.
    const out = emptyMasterPeek();
    bus.peek(out);
    expect([out.left, out.right]).toEqual(CHANNEL_PEAKS);
    expect(windows).toEqual([METER_WINDOW, METER_WINDOW]);
  });
});

describe("the master bus's meter", () => {
  it("reads its level as the power of the louder channel", () => {
    // One click on the left and a steady level on the right: the left peaks higher, and the
    // right carries the power.
    const { context } = fakeContext((channel, at) => {
      if (channel === 1) return 0.5;
      return at === 0 ? 0.9 : 0;
    });
    const out = emptyMasterPeek();
    createMasterBus(context).peek(out);
    expect(out.left).toBeCloseTo(0.9, 6);
    expect(out.right).toBe(0.5);
    expect(out.level).toBeCloseTo(0.5, 6);
    const quiet = emptyMasterPeek();
    createMasterBus(fakeContext(() => 0).context).peek(quiet);
    expect(quiet).toEqual(emptyMasterPeek());
  });
});

describe("the master bus's ceiling", () => {
  it("saturates toward the ceiling rather than clipping at it", () => {
    const { context, shapers } = fakeContext();
    createMasterBus(context);
    const curve = shapers[0]?.curve;
    if (curve === null || curve === undefined) throw new Error("the bus built no soft clip curve");
    expect(shapers[0]?.oversample).toBe("4x");
    expect(Math.max(...curve)).toBeLessThanOrEqual(SOFT_CLIP_CEILING);
    expect(Math.min(...curve)).toBeGreaterThanOrEqual(-SOFT_CLIP_CEILING);
    // Strictly rising the whole way: a hard clip is flat past its threshold.
    const steps = Array.from({ length: curve.length - 1 }, (_, i) => curve[i + 1]! - curve[i]!);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    // Transparent where it is quiet and compressive at the top.
    const dx = 2 / (curve.length - 1);
    expect(steps[curve.length / 2]! / dx).toBeCloseTo(1, 2);
    expect(steps[curve.length - 2]! / dx).toBeLessThan(0.5);
  });
});

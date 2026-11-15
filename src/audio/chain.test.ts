import { describe, expect, it } from "vitest";

import { buildSourceChain, METER_WINDOW } from "./chain";
import { asFakeNode, fakeContext, type FakeNode, required } from "./effects/rackFake";
import { effectParamDefaults } from "./params";
import { PARAM_RAMP_SECS } from "./ramp";

const edges = (node: AudioNode | FakeNode): FakeNode[] => [
  ...("connections" in node ? node : asFakeNode(node)).connections,
];

/**
 * A chain over a fresh fake context. The gains it builds, in order: the fader, the mute, then the
 * rack's own input.
 */
function rig() {
  const fake = fakeContext();
  const destination = fake.node("destination");
  const chain = buildSourceChain(fake.context, destination);
  const fader = required(fake.gains, 0);
  const mute = required(fake.gains, 1);
  const meter = required(fake.analysers, 0);
  return { ...fake, destination, chain, fader, mute, meter };
}

describe("the source chain", () => {
  it("runs rack, fader, mute, destination, with the meter tapped above the mute", () => {
    const { chain, destination, fader, mute, meter, gains } = rig();
    const rackInput = required(gains, 2);
    expect(asFakeNode(chain.input)).toBe(rackInput);
    expect(edges(rackInput)).toEqual([fader]);
    expect(edges(fader)).toEqual([mute, meter]);
    expect(edges(mute)).toEqual([destination]);
    expect(meter.fftSize).toBe(METER_WINDOW);
  });

  it("puts every effect before the fader", () => {
    const { chain, fader, gains } = rig();
    chain.addEffect("t1", "trim", effectParamDefaults("trim"));
    const trim = required(gains, 3);
    expect(edges(required(gains, 2))).toEqual([trim]);
    expect(edges(trim)).toEqual([fader]);
    chain.setEffectBypass("t1", true);
    expect(edges(required(gains, 2))).toEqual([fader]);
    chain.setEffectBypass("t1", false);
    chain.removeEffect("t1");
    expect(edges(required(gains, 2))).toEqual([fader]);
  });
});

describe("moves and lanes on the source chain", () => {
  it("starts the fader at its declared default and ramps a move onto it", () => {
    const { chain, fader } = rig();
    expect(fader.gain.value).toBe(1);
    chain.setParam(null, "source.gain", 0.5, 2);
    expect(fader.gain.ramps).toEqual([[0.5, 2 + PARAM_RAMP_SECS]]);
  });

  it("routes an instance's move through the rack, and refuses a mismatched address", () => {
    const { chain, gains } = rig();
    chain.addEffect("t1", "trim", effectParamDefaults("trim"));
    chain.setParam("t1", "trim.gain", 1.5, 1);
    expect(required(gains, 3).gain.ramps).toEqual([[1.5, 1 + PARAM_RAMP_SECS]]);
    expect(() => {
      chain.setParam(null, "trim.gain", 1, 1);
    }).toThrow(/needs an instance: trim.gain/u);
    expect(() => {
      chain.setParam("t1", "source.gain", 1, 1);
    }).toThrow(/names no instance: source.gain/u);
  });

  it("lays a lane on the fader or on the instance it names", () => {
    const { chain, fader, gains } = rig();
    chain.addEffect("t1", "trim", effectParamDefaults("trim"));
    const lane = [
      { at: 0, value: 0.2 },
      { at: 1, value: 0.8 },
    ];
    chain.setAutomation(null, "source.gain", lane, 1, 4);
    expect(fader.gain.ramps.at(-1)).toEqual([0.8, 5]);
    chain.setAutomation("t1", "trim.gain", lane, 1, 6);
    expect(required(gains, 3).gain.ramps.at(-1)).toEqual([0.8, 7]);
  });
});

describe("the source chain's mute and meter", () => {
  it("mutes on its last gain, ramped from where the clock stands, and leaves the fader alone", () => {
    const { chain, fader, mute, now } = rig();
    now(2);
    chain.setMuted(true);
    expect(mute.gain.ramps).toEqual([[0, 2 + PARAM_RAMP_SECS]]);
    now(5);
    chain.setMuted(false);
    expect(mute.gain.ramps.at(-1)).toEqual([1, 5 + PARAM_RAMP_SECS]);
    expect(fader.gain.ramps).toEqual([]);
  });

  it("reads the loudest sample of the meter window, copying it once a tick", () => {
    const { chain, meter, now } = rig();
    meter.window = (at) => (at === 3 ? -0.75 : 0.25);
    now(1);
    expect(chain.level()).toBe(0.75);
    expect(chain.level()).toBe(0.75);
    expect(meter.fetches).toBe(1);
    now(2);
    chain.level();
    expect(meter.fetches).toBe(2);
  });

  it("lets go of every node it built on dispose", () => {
    const { chain, fader, mute, gains } = rig();
    chain.addEffect("t1", "trim", effectParamDefaults("trim"));
    chain.dispose();
    for (const node of [fader, mute, required(gains, 2), required(gains, 3)]) {
      expect(edges(node)).toEqual([]);
    }
  });
});

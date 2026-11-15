import { describe, expect, it } from "vitest";

import { crestFactor, type Peaks, peakMagnitude, peaks, rmsMagnitude } from "./peaks";

describe("peakMagnitude", () => {
  it("takes the loudest magnitude, whichever side of zero it is on", () => {
    expect(peakMagnitude(Float32Array.of(0.25, -0.9, 0.5))).toBeCloseTo(0.9, 6);
    expect(peakMagnitude(Float32Array.of(-0.1, -0.2))).toBeCloseTo(0.2, 6);
  });

  it("reads a silent or empty window as 0 rather than as nothing", () => {
    expect(peakMagnitude(new Float32Array(0))).toBe(0);
    expect(peakMagnitude(new Float32Array(4))).toBe(0);
  });

  it("does not clamp a window hotter than full scale, which is what a meter must show", () => {
    expect(peakMagnitude(Float32Array.of(0.5, 1.4))).toBeCloseTo(1.4, 6);
  });
});

/** One window of `length` samples, `fill` written across it: the shape an analyser hands over. */
const windowOf = (length: number, fill: (at: number) => number): Float32Array =>
  Float32Array.from({ length }, (_, at) => fill(at));

/** A sine of `cycles` whole cycles across a window of `length`, so its frequency is exact. */
const sineOf = (length: number, cycles: number): Float32Array =>
  windowOf(length, (at) => Math.sin((2 * Math.PI * cycles * at) / length));

describe("rmsMagnitude", () => {
  it("takes the power the window carries and not its loudest sample", () => {
    // A sine's RMS is its peak over root two.
    const sine = sineOf(1024, 64);
    expect(rmsMagnitude(sine)).toBeCloseTo(peakMagnitude(sine) / Math.SQRT2, 4);
    // A window at one level reads that level; a silent or empty one reads 0 rather than nothing.
    expect(rmsMagnitude(windowOf(64, () => 0.5))).toBeCloseTo(0.5, 6);
    expect(rmsMagnitude(new Float32Array(64))).toBe(0);
    expect(rmsMagnitude(new Float32Array(0))).toBe(0);
  });
});

describe("crestFactor", () => {
  it("is the peak over the RMS: root two for a sine, one for a constant", () => {
    expect(crestFactor(sineOf(1024, 64))).toBeCloseTo(Math.SQRT2, 4);
    expect(crestFactor(windowOf(64, () => -0.5))).toBeCloseTo(1, 6);
    // One loud sample in a quiet window stands far above its power: root of the window length.
    expect(crestFactor(windowOf(64, (at) => (at === 0 ? 1 : 0)))).toBeCloseTo(8, 6);
  });

  it("reads the same two numbers peakMagnitude and rmsMagnitude answer", () => {
    for (const window of [sineOf(1024, 64), windowOf(1024, (at) => (at < 4 ? 1 : 0))]) {
      expect(crestFactor(window)).toBeCloseTo(peakMagnitude(window) / rmsMagnitude(window), 6);
    }
  });

  it("takes the caller's own peak and RMS instead of scanning again", () => {
    // The window is silent, so any answer but 2 means it was scanned.
    expect(crestFactor(new Float32Array(64), 0.8, 0.4)).toBe(2);
  });

  it("reads a window with nothing in it as 0 rather than a ratio of two zeroes", () => {
    expect(crestFactor(new Float32Array(64))).toBe(0);
    expect(crestFactor(new Float32Array(0))).toBe(0);
    expect(crestFactor(Float32Array.of(1), 1, 0)).toBe(0);
  });
});

describe("peaks", () => {
  it("reduces each column to the extremes of the samples inside it", () => {
    const samples = Float32Array.of(0, 0.5, -0.25, 1, -1, 0.75);
    const drawn: Peaks = peaks([samples], 3);
    expect([...drawn.max]).toEqual([0.5, 1, 0.75]);
    expect([...drawn.min]).toEqual([0, -0.25, -1]);
  });

  it("takes the extremes across every channel, so nothing loud is drawn quiet", () => {
    const left = Float32Array.of(0.5, 0);
    const right = Float32Array.of(0, -0.75);
    const { min, max } = peaks([left, right], 1);
    expect(max[0]).toBeCloseTo(0.5, 6);
    expect(min[0]).toBeCloseTo(-0.75, 6);
  });

  it("leaves a column with no samples flat rather than borrowing its neighbor's", () => {
    const { min, max } = peaks([Float32Array.of(1, -1)], 4);
    expect([...max]).toEqual([0, 1, 0, 0]);
    expect([...min]).toEqual([0, 0, 0, -1]);
  });

  it("refuses a column count it cannot lay out", () => {
    expect(() => peaks([Float32Array.of(1)], 0)).toThrow(/columns/u);
    expect(() => peaks([Float32Array.of(1)], 1.5)).toThrow(/columns/u);
  });

  it("refuses the channel shapes the rest of the tier refuses", () => {
    // The layout comes from channel 0, so a shorter channel would silently read as zeros
    // past its end and the answer would depend on channel order.
    expect(() => peaks([], 4)).toThrow(/channel/u);
    expect(() => peaks([Float32Array.of(1, -1), Float32Array.of(1)], 2)).toThrow(/length/u);
  });
});

import { describe, expect, it } from "vitest";

import { assertBuffer, assertChannels } from "./channels";

const ramp = (frames: number): Float32Array =>
  Float32Array.from({ length: frames }, (_, index) => index);

describe("assertChannels", () => {
  it("returns the frame count every channel agrees on", () => {
    expect(assertChannels([ramp(4), ramp(4)], "a test")).toBe(4);
  });

  it("refuses a set with no channels and one whose channels differ in length", () => {
    expect(() => assertChannels([], "a test")).toThrow(/at least one channel/u);
    expect(() => assertChannels([ramp(4), ramp(3)], "a test")).toThrow(/differ in length/u);
  });
});

describe("assertBuffer", () => {
  it("refuses a rate that cannot place a frame, naming the caller as it does for channels", () => {
    expect(assertBuffer([ramp(4), ramp(4)], 48_000, "a test")).toBe(4);
    expect(() => assertBuffer([ramp(4)], 0, "a test")).toThrow(/a test sample rate/u);
    expect(() => assertBuffer([], 48_000, "a test")).toThrow(/a test needs at least one channel/u);
  });
});

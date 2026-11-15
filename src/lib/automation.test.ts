import { describe, expect, it } from "vitest";

import {
  type AutomationLane,
  type AutomationRange,
  type LaneBounds,
  laneSpan,
  MAX_LANE_SPAN,
  MIN_LANE_SPAN,
  normalizeAutomationLane,
  playedLane,
  sameGesture,
  stretchLane,
} from "./automation";

const lane: AutomationLane = [
  { at: 0, value: 0.25 },
  { at: 0.5, value: 1.25 },
  { at: 2, value: 0.75 },
];

describe("a lane's span and identity", () => {
  it("is its last point's time long", () => {
    expect(laneSpan(lane)).toBe(2);
    expect(laneSpan([])).toBe(0);
    expect(laneSpan([{ at: 0, value: 1 }])).toBe(0);
  });

  it("is the same gesture whenever every value agrees, at whatever length", () => {
    expect(sameGesture(lane, [...lane])).toBe(true);
    // The same gesture stretched: the values in order are what says it is still that gesture.
    expect(sameGesture(lane, stretchLane(lane, 8))).toBe(true);
    expect(sameGesture(lane, lane.slice(0, 2))).toBe(false);
    expect(
      sameGesture(lane, [
        { at: 0, value: 0.25 },
        { at: 0.5, value: 1.25 },
        { at: 2, value: 0.7 },
      ]),
    ).toBe(false);
    expect(sameGesture([], [])).toBe(true);
  });
});

const gain: AutomationRange = { min: 0, max: 1.5 };

describe("normalizing a lane off the wire", () => {
  it("sorts seconds, keeps the last duplicate, and clamps values", () => {
    expect(
      normalizeAutomationLane(
        [
          { at: 2, value: 2 },
          { at: 1, value: 0.25 },
          { at: 2, value: 0.75 },
        ],
        gain,
      ),
    ).toEqual([
      { at: 1, value: 0.25 },
      { at: 2, value: 0.75 },
    ]);
  });

  it("shares parameter quantization and canonicalizes signed zero", () => {
    const normalized = normalizeAutomationLane(
      [
        { at: -0, value: -0 },
        { at: 0.3, value: 0.1 + 0.2 },
      ],
      { min: -1, max: 1, step: 0.1 },
    );
    expect(normalized).toEqual([
      { at: 0, value: 0 },
      { at: 0.3, value: 0.3 },
    ]);
    expect(Object.is(normalized[0]?.at, -0)).toBe(false);
    expect(Object.is(normalized[0]?.value, -0)).toBe(false);
  });

  it("rejects malformed times and values before they reach a session or graph", () => {
    expect(() => normalizeAutomationLane([{ at: -1, value: 1 }], gain)).toThrow(/negative/u);
    expect(() => normalizeAutomationLane([{ at: Number.NaN, value: 1 }], gain)).toThrow(/finite/u);
    expect(() =>
      normalizeAutomationLane([{ at: Number.POSITIVE_INFINITY, value: 1 }], gain),
    ).toThrow(/finite/u);
    expect(() =>
      normalizeAutomationLane([{ at: 0, value: Number.NEGATIVE_INFINITY }], gain),
    ).toThrow(/finite/u);
  });
});

describe("refusing a lane off the wire", () => {
  it("rejects a shape that is not a list of exactly at and value", () => {
    expect(() => normalizeAutomationLane({ at: 0, value: 1 }, gain)).toThrow(/not an array/u);
    expect(() => normalizeAutomationLane([null], gain)).toThrow(/point 0 is not an object/u);
    expect(() => normalizeAutomationLane([{ at: 0 }], gain)).toThrow(/point 0 has keys/u);
    expect(() => normalizeAutomationLane([{ at: 0, value: 1, drawn: true }], gain)).toThrow(
      /point 0 has keys/u,
    );
  });
});

describe("stretching a lane", () => {
  it("reports exactly the span it was stretched to", () => {
    expect(laneSpan(stretchLane(lane, 5))).toBe(5);
    expect(laneSpan(stretchLane(lane, 0.3))).toBe(0.3);
    // 0.1 of 2 scaled point by point lands an ulp off 0.1, a span nobody could ask for again.
    expect(laneSpan(stretchLane(lane, 0.1))).toBe(0.1);
  });

  it("keeps the shape: every point at the same fraction of the cycle, at the same value", () => {
    expect(stretchLane(lane, 4)).toEqual([
      { at: 0, value: 0.25 },
      { at: 1, value: 1.25 },
      { at: 4, value: 0.75 },
    ]);
    expect(stretchLane(lane, 1)).toEqual([
      { at: 0, value: 0.25 },
      { at: 0.25, value: 1.25 },
      { at: 1, value: 0.75 },
    ]);
  });

  it("holds the span inside the lengths a lane may have", () => {
    expect(laneSpan(stretchLane(lane, 10_000))).toBe(MAX_LANE_SPAN);
    expect(laneSpan(stretchLane(lane, 0.000_1))).toBe(MIN_LANE_SPAN);
  });

  it("refuses a lane with no length, because there is nothing to scale", () => {
    expect(() => stretchLane([], 2)).toThrow(RangeError);
    expect(() => stretchLane([{ at: 0, value: 1 }], 2)).toThrow(RangeError);
  });

  it("leaves the lane it read untouched", () => {
    const before = structuredClone(lane);
    stretchLane(lane, 9);
    expect(lane).toEqual(before);
  });
});

const range: AutomationRange = { min: 0, max: 1 };
const ramp: AutomationLane = [
  { at: 0, value: 0 },
  { at: 0.5, value: 0.5 },
  { at: 1, value: 1 },
];

describe("the lane as played inside its bounds", () => {
  it("is the gesture itself where no bounds are set", () => {
    // How a host asks: by looking the parameter up in the bounds it holds.
    const held: Partial<Record<string, LaneBounds>> = {};
    expect(playedLane(ramp, range, held["gain"])).toBe(ramp);
  });

  it("reads the whole range onto the bounds, both ends included", () => {
    const bounds: LaneBounds = { min: 0.25, max: 0.75 };
    expect(playedLane(ramp, range, bounds)).toEqual([
      { at: 0, value: 0.25 },
      { at: 0.5, value: 0.5 },
      { at: 1, value: 0.75 },
    ]);
  });

  it("squeezes rather than clamps: a point below the floor keeps its share of the window", () => {
    // A clamp would put both points on the floor and call them the same gesture.
    expect(
      playedLane(
        [
          { at: 0, value: 0 },
          { at: 1, value: 0.2 },
        ],
        range,
        { min: 0.6, max: 0.8 },
      ),
    ).toEqual([
      { at: 0, value: 0.6 },
      { at: 1, value: 0.64 },
    ]);
  });

  it("holds a point's fraction of a range that does not start at zero, and its time", () => {
    // 2150 is a quarter of the way up 200..8000, and a quarter of 200..4100 is 1175.
    expect(
      playedLane([{ at: 3, value: 2150 }], { min: 200, max: 8000 }, { min: 200, max: 4100 }),
    ).toEqual([{ at: 3, value: 1175 }]);
  });

  it("holds the squeezed values to the parameter's own step", () => {
    expect(
      playedLane([{ at: 3, value: 2 }], { min: 0, max: 4, step: 1 }, { min: 0, max: 2 }),
    ).toEqual([{ at: 3, value: 1 }]);
  });
});

describe("the lane as played at the edges of what bounds can be", () => {
  it("flattens onto one value for bounds with no width, and leaves the lane it read alone", () => {
    const before = structuredClone(ramp);
    expect(playedLane(ramp, range, { min: 0.4, max: 0.4 })).toEqual([
      { at: 0, value: 0.4 },
      { at: 0.5, value: 0.4 },
      { at: 1, value: 0.4 },
    ]);
    expect(ramp).toEqual(before);
  });

  it("is the gesture itself for bounds that are the whole range", () => {
    expect(playedLane(ramp, range, { min: 0, max: 1 })).toEqual(ramp);
    expect(playedLane([], range, { min: 0.2, max: 0.4 })).toEqual([]);
  });

  it("refuses a range with no width, because there is no fraction to read", () => {
    expect(() => playedLane([{ at: 0, value: 1 }], { min: 1, max: 1 }, { min: 1, max: 1 })).toThrow(
      RangeError,
    );
  });
});

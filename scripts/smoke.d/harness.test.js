import { describe, expect, it } from "vitest";

import { fail, inLane, report, SmokeFailure } from "./harness.js";

describe("fail", () => {
  it("throws an assertion that read the page and disagreed with it, carrying its evidence", () => {
    let assertion;
    try {
      fail("the renders lane read 3, wanted 2", { got: 3 });
    } catch (error) {
      assertion = error;
    }
    expect(assertion).toBeInstanceOf(SmokeFailure);
    expect(assertion.message).toBe("the renders lane read 3, wanted 2");
    expect(assertion.evidence).toEqual({ got: 3 });
  });
});

describe("report", () => {
  it("lands in the lane it was made in, across every await, whichever lane finishes first", async () => {
    const first = [];
    const second = [];
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const slow = inLane(first, async () => {
      await held;
      report("first, made last");
    });
    await inLane(second, async () => {
      await Promise.resolve();
      report("second, made first");
    });
    release();
    await slow;
    expect(first).toEqual(["first, made last"]);
    expect(second).toEqual(["second, made first"]);
  });

  it("refuses a claim made outside every lane, which no summary would print", () => {
    expect(() => {
      report("nowhere");
    }).toThrow(/outside a lane/u);
  });
});

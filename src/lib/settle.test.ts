import { describe, expect, it } from "vitest";

import { rackSettleSecs, SETTLE_FLOOR_SECS } from "./settle";

describe("rackSettleSecs", () => {
  it("takes the longest memory rather than their sum, because the stages run at once", () => {
    expect(rackSettleSecs([2, 8, 4])).toBe(8);
  });

  it("never goes under the floor, so a rack of nothing still settles", () => {
    expect(rackSettleSecs([])).toBe(SETTLE_FLOOR_SECS);
    expect(rackSettleSecs([0.001])).toBe(SETTLE_FLOOR_SECS);
  });

  it("carries one infinity out past everything else in the rack", () => {
    expect(rackSettleSecs([2, Number.POSITIVE_INFINITY, 4])).toBe(Number.POSITIVE_INFINITY);
  });
});

import { describe, expect, it } from "vitest";

import { renderRate } from "./progress";

describe("renderRate", () => {
  it("is seconds of audio per second of wall clock", () => {
    expect(renderRate({ renderedSecs: 10, totalSecs: 60, wallSecs: 2 })).toBe(5);
  });

  it("is null until both clocks have moved, rather than a division by nothing", () => {
    expect(renderRate({ renderedSecs: 0, totalSecs: 60, wallSecs: 2 })).toBeNull();
    expect(renderRate({ renderedSecs: 10, totalSecs: 60, wallSecs: 0 })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { EventBus, RING_CAPACITY } from "./bus";
import { manualClock } from "./clock";

describe("stamping and forwarding", () => {
  it("stamps events with a gapless seq and the clock's now", () => {
    const clock = manualClock(1.5);
    const bus = new EventBus(clock);
    const first = bus.emit({ t: "error", detail: "one" });
    clock.set(2.25);
    const second = bus.emit({ t: "error", detail: "two" });

    expect([first.seq, second.seq]).toEqual([0, 1]);
    expect([first.at, second.at]).toEqual([1.5, 2.25]);
    expect(typeof first.wall).toBe("number");
    expect(bus.emitted()).toBe(2);
  });

  it("takes an `at` from a fact that knows its own time", () => {
    const bus = new EventBus(manualClock(5));
    expect(bus.emit({ t: "xrun", detail: "late" }, 4.75).at).toBe(4.75);
  });

  it("forwards every event to subscribers as it is emitted, until unsubscribed", () => {
    const bus = new EventBus(manualClock());
    const seen: string[] = [];
    const off = bus.on((event) => {
      seen.push(`${event.seq}:${event.t}`);
    });
    bus.emit({ t: "error", detail: "a" });
    bus.emit({ t: "xrun", detail: "b" });
    off();
    bus.emit({ t: "error", detail: "after" });

    expect(seen).toEqual(["0:error", "1:xrun"]);
  });
});

describe("when delivery goes wrong", () => {
  it("a throwing subscriber costs the others nothing, and lands on the log as an error", () => {
    const bus = new EventBus(manualClock());
    bus.on(() => {
      throw new Error("broken subscriber");
    });
    const seen: string[] = [];
    bus.on((event) => {
      seen.push(`${event.seq}:${event.t}`);
    });

    const event = bus.emit({ t: "xrun", detail: "x" });

    expect(event.seq).toBe(0);
    expect(seen).toEqual(["0:xrun", "1:error"]);
    const report = bus.ring().at(-1);
    expect(report).toMatchObject({ t: "error" });
    expect(report && "detail" in report && report.detail).toMatch(/broken subscriber/u);
  });

  it("overflows the ring by dropping the oldest, leaving a visible seq gap at the head", () => {
    const bus = new EventBus(manualClock());
    const total = RING_CAPACITY + 7;
    for (let i = 0; i < total; i++) bus.emit({ t: "error", detail: String(i) });

    const ring = bus.ring();
    expect(ring).toHaveLength(RING_CAPACITY);
    expect(ring.map((event) => event.seq)).toEqual(ring.map((_, i) => 7 + i));
    expect(ring.at(-1)?.seq).toBe(total - 1);
    expect(bus.dropped()).toBe(7);
  });
});

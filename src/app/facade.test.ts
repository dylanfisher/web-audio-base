// One `it` per pinned wire behavior: envelopes, deadlines, malformed input and the read channels.
import { describe, expect, it, vi } from "vitest";

import { manualClock } from "./clock";
import type { Command, Envelope } from "./commands";
import type { Event } from "./events";
import { createInstrument } from "./facade";
import { HEAP_READ_INTERVAL_MS } from "./stats";

const rename = (name: string): Command => ({ t: "source.rename", source: "a", name });

// The wire is untyped by nature: this stands where ./scripts/drive will, feeding in JSON that has
// forgotten its types. The facade's runtime checks are the guard.
// oxlint-disable-next-line no-unsafe-type-assertion
const wire = (json: string) => JSON.parse(json) as Envelope;

/** An instrument holding one source, `a`, with a recorder attached after the add. */
const oneSource = (at = 0) => {
  const clock = manualClock(at);
  const instrument = createInstrument(clock);
  instrument.send({ t: "source.add", source: "a", name: "First" });
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  return { clock, instrument, events };
};

describe("commands through the bus", () => {
  it("round-trips an envelope: serialized command in, stamped event out", () => {
    const { instrument, events } = oneSource(4);

    instrument.send(wire(JSON.stringify({ cmd: rename("Kick") })));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      seq: 2,
      at: 4,
      t: "source.renamed",
      source: "a",
      name: "Kick",
    });
    expect(instrument.probe().sourceList[0]?.name).toBe("Kick");
  });

  it("delivers a scheduled command at its `at`, stamped with the time it ran", () => {
    const { clock, instrument, events } = oneSource();

    instrument.send({ at: 2, cmd: rename("Later") });
    expect(events).toEqual([]);
    expect(instrument.probe().sourceList[0]?.name).toBe("First");
    expect(instrument.stats().queued).toBe(1);

    clock.set(2);
    instrument.pump();
    expect(events[0]).toMatchObject({ t: "source.renamed", at: 2, name: "Later" });
    expect(instrument.stats().queued).toBe(0);
  });
});

describe("missed deadlines", () => {
  it("reports an envelope delivered long after it came due, and still runs it", () => {
    const { clock, instrument, events } = oneSource();

    instrument.send({ at: 1, cmd: rename("Late") });
    // The pump did not run for a whole second after the envelope was due: the one deadline the
    // instrument can miss.
    clock.set(2);
    instrument.pump();

    expect(events[0]).toMatchObject({
      t: "xrun",
      detail: /source\.rename delivered 1000\.0ms late/u,
    });
    expect(events[1]).toMatchObject({ t: "source.renamed", name: "Late" });
  });

  it("says nothing about an `at` that was already history when the envelope was sent", () => {
    const { instrument, events } = oneSource(5);
    instrument.send({ at: 0, cmd: rename("Past") });
    expect(events).toMatchObject([{ t: "source.renamed", name: "Past" }]);
  });

  it("says nothing about an envelope delivered on time", () => {
    const { clock, instrument, events } = oneSource();
    instrument.send(rename("Now"));
    instrument.send({ at: 1, cmd: rename("Then") });
    clock.set(1);
    instrument.pump();
    expect(events.filter((event) => event.t === "xrun")).toEqual([]);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("malformed wire input", () => {
  it("throws on an unknown command", () => {
    const { instrument } = oneSource();
    expect(() => {
      instrument.send(wire('{"t":"source.explode","source":"a"}'));
    }).toThrow(/unknown command: source\.explode/u);
  });

  it("names the problem when sent something that is no object at all", () => {
    const { instrument } = oneSource();
    expect(() => {
      instrument.send(wire("null"));
    }).toThrow(/not a command or envelope/u);
    expect(() => {
      instrument.send(wire('"source.add"'));
    }).toThrow(/not a command or envelope/u);
  });

  it("refuses an envelope whose cmd is not a command, while there is a caller to throw to", () => {
    const { instrument } = oneSource();
    expect(() => {
      instrument.send(wire('{"at":5,"cmd":null}'));
    }).toThrow(/envelope\.cmd is not a command/u);
    expect(() => {
      instrument.send(wire('{"at":5,"cmd":"source.add"}'));
    }).toThrow(/envelope\.cmd is not a command/u);
    expect(instrument.stats().queued).toBe(0);
  });

  it("turns a scheduled malformed command into an error event: pump() has no caller", () => {
    const { clock, instrument, events } = oneSource();
    instrument.send(wire('{"at":1,"cmd":{"t":"source.explode","source":"a"}}'));
    instrument.send({ at: 1, cmd: rename("After") });
    clock.set(1);
    expect(() => {
      instrument.pump();
    }).not.toThrow();

    expect(events[0]).toMatchObject({ t: "error", detail: /source\.explode/u });
    // The bad envelope cost itself, never the one queued behind it.
    expect(events[1]).toMatchObject({ t: "source.renamed", name: "After" });
  });

  it("never blames a bystander: a stale bad envelope coming due inside send() is an event", () => {
    const { clock, instrument, events } = oneSource();
    instrument.send(wire('{"at":1,"cmd":{"t":"source.explode","source":"a"}}'));
    clock.set(1);
    expect(() => {
      instrument.send(rename("Bystander"));
    }).not.toThrow();

    expect(events[0]).toMatchObject({ t: "error", detail: /source\.explode/u });
    expect(events[1]).toMatchObject({ t: "source.renamed", name: "Bystander" });
  });

  it("routes throws by envelope, not command identity, when one object is sent twice", () => {
    const { clock, instrument, events } = oneSource();
    // oxlint-disable-next-line no-unsafe-type-assertion -- untyped JSON is the point
    const cmd = JSON.parse('{"t":"source.explode","source":"a"}') as Command;
    instrument.send({ at: 1, cmd });
    // Past due, but inside the xrun tolerance: only the throw routing is on trial.
    clock.set(1.04);
    expect(() => {
      instrument.send(cmd);
    }).toThrow(/unknown command/u);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ t: "error", detail: /source\.explode/u });
    instrument.pump();
    expect(events).toHaveLength(1);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("the read channels", () => {
  it("probe() is plain JSON: a round trip through the wire loses nothing", () => {
    const { instrument } = oneSource(1);
    instrument.send({ t: "source.mute", source: "a", muted: true });
    const probe = instrument.probe();
    expect(JSON.parse(JSON.stringify(probe))).toEqual(probe);
    expect(probe.at).toBe(1);
  });

  it("ring() holds every event emitted, oldest first", () => {
    const { instrument } = oneSource();
    instrument.send(rename("Two"));
    expect(instrument.ring().map(({ seq, t }) => [seq, t])).toEqual([
      [0, "source.added"],
      [1, "source.activated"],
      [2, "source.renamed"],
    ]);
  });

  it("stats() counts what each owner holds, and answers no counter it cannot measure", () => {
    const { clock, instrument } = oneSource();
    clock.set(3);
    expect(instrument.stats()).toMatchObject({
      at: 3,
      events: 2,
      dropped: 0,
      queued: 0,
      decoding: 0,
      context: "none",
      audioLoad: null,
      bufferMb: 0,
    });
  });

  it("stats() refills one object and asks the browser for the heap on its own slow cadence", () => {
    // The cadence is wall time, driven here rather than waited out.
    const wall = vi.spyOn(performance, "now").mockReturnValue(1000);
    const { instrument } = oneSource();
    let asked = 0;
    Object.defineProperty(performance, "memory", {
      configurable: true,
      get: () => {
        asked++;
        return { usedJSHeapSize: 2 * 1024 * 1024 };
      },
    });
    try {
      expect(instrument.stats()).toBe(instrument.stats());
      expect(instrument.stats().heapMb).toBe(2);
      expect(asked).toBe(1);
      wall.mockReturnValue(1000 + HEAP_READ_INTERVAL_MS - 1);
      instrument.stats();
      expect(asked).toBe(1);
      wall.mockReturnValue(1000 + HEAP_READ_INTERVAL_MS);
      expect(instrument.stats().heapMb).toBe(2);
      expect(asked).toBe(2);
    } finally {
      wall.mockRestore();
      Reflect.deleteProperty(performance, "memory");
    }
  });

  it("state is the store's read half: it sees every write and offers none", () => {
    const { instrument } = oneSource();
    let seen = 0;
    const off = instrument.state.subscribe(() => {
      seen++;
    });
    instrument.send(rename("Seen"));
    off();
    expect(seen).toBe(1);
    expect(instrument.state.getState().sourceList[0]?.name).toBe("Seen");
  });
});

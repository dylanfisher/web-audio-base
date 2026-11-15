// Command-chain tests for the transport commands over the silent engine: what each asks of the
// graph, and what each refuses on the log rather than asking (0006, 0007).
import { describe, expect, it } from "vitest";

import { GEN_SECS } from "@/lib/waveform";

import type { Engine } from "./audioEngine";
import { manualClock } from "./clock";
import type { Command } from "./commands";
import { silentEngine } from "./engineDouble";
import type { Event } from "./events";
import { createInstrument } from "./facade";

/** A double that records every transport call and plans what it is told to play. */
const recording = (calls: string[]): Engine => {
  const planned = new Set<string>();
  return silentEngine({
    load: (source) => {
      calls.push(`load:${source}`);
      return GEN_SECS;
    },
    play: (source) => {
      calls.push(`play:${source}`);
      planned.add(source);
    },
    pause: (source) => {
      calls.push(`pause:${source}`);
      planned.delete(source);
    },
    stop: (source) => {
      calls.push(`stop:${source}`);
      planned.delete(source);
    },
    seek: (source, position) => {
      calls.push(`seek:${source}:${position}`);
    },
    planned: (source) => planned.has(source),
  });
};

/** Two sources, `a` loaded and `b` empty, on the recording double. */
const fixture = () => {
  const calls: string[] = [];
  const instrument = createInstrument(manualClock(), () => recording(calls));
  instrument.send({ t: "source.add", source: "a", name: "A" });
  instrument.send({ t: "source.add", source: "b", name: "B" });
  instrument.send({ t: "source.load", source: "a", ref: { gen: "click-train" } });
  calls.length = 0;
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  return { instrument, calls, events };
};

const errorsIn = (events: Event[]): string[] =>
  events.flatMap((event) => (event.t === "error" ? [event.detail] : []));

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("the transport commands", () => {
  it("toggles a loaded source from the graph's plan, pausing rather than rewinding", () => {
    const { instrument, calls } = fixture();
    instrument.send({ t: "source.play.toggle", source: "a" });
    instrument.send({ t: "source.play.toggle", source: "a" });
    expect(calls).toEqual(["play:a", "pause:a"]);
  });

  it("hands the graph a seek and a stop, and enters nothing durable for either", () => {
    const { instrument, calls, events } = fixture();
    instrument.send({ t: "source.seek", source: "a", position: 1.5 });
    instrument.send({ t: "source.stop", source: "a" });
    instrument.send({ t: "source.pause", source: "a" });
    expect(calls).toEqual(["seek:a:1.5", "stop:a", "pause:a"]);
    // The graph reports what it did; the commands themselves say nothing.
    expect(events).toEqual([]);
  });

  it.each<{ name: string; command: Command }>([
    { name: "play", command: { t: "source.play", source: "b" } },
    { name: "toggle", command: { t: "source.play.toggle", source: "b" } },
    { name: "seek", command: { t: "source.seek", source: "b", position: 1 } },
  ])("refuses to $name a source with nothing loaded, on the log", ({ command }) => {
    const { instrument, calls, events } = fixture();
    instrument.send(command);
    expect(calls).toEqual([]);
    expect(errorsIn(events)).toEqual(["source b has nothing loaded"]);
  });

  it("throws for a seek to a position that is not a finite number", () => {
    const { instrument, calls } = fixture();
    expect(() => {
      instrument.send({ t: "source.seek", source: "a", position: Number.NaN });
    }).toThrow(/source\.seek position is not a finite number/u);
    expect(calls).toEqual([]);
  });

  it("records a generated load as the session's source, through the graph", () => {
    const { instrument, calls, events } = fixture();
    instrument.send({ t: "source.load", source: "b", ref: { gen: "sine", hz: 220 } });
    expect(calls).toEqual(["load:b"]);
    expect(instrument.probe().sources.b).toMatchObject({
      source: { gen: "sine", hz: 220 },
      duration: GEN_SECS,
    });
    expect(events).toMatchObject([{ t: "source.loaded", source: "b", duration: GEN_SECS }]);
  });

  it("refuses a blob load with nothing to read it from, and changes nothing", () => {
    const { instrument, calls, events } = fixture();
    instrument.send({ t: "source.load", source: "b", ref: { blobId: "import:x:kick.wav" } });
    expect(calls).toEqual([]);
    expect(instrument.probe().sources.b?.source).toBeNull();
    expect(errorsIn(events)).toEqual(["no persistence: source.load cannot retrieve a blob"]);
  });

  it("refuses a load that is not a source at all, synchronously", () => {
    const { instrument } = fixture();
    expect(() => {
      instrument.send({ t: "source.load", source: "a", ref: { blobId: "" } });
    }).toThrow(/non-empty string/u);
    expect(() => {
      instrument.send(
        // oxlint-disable-next-line no-unsafe-type-assertion -- untyped JSON is the point
        JSON.parse('{"t":"source.load","source":"a","ref":{"gen":"theremin"}}') as Command,
      );
    }).toThrow(/gen is unknown/u);
  });
});

describe("with no audio host", () => {
  it.each<Command>([
    { t: "source.play", source: "a" },
    { t: "source.play.toggle", source: "a" },
    { t: "source.pause", source: "a" },
    { t: "source.stop", source: "a" },
    { t: "source.seek", source: "a", position: 1 },
    { t: "source.load", source: "a", ref: { gen: "sine" } },
  ])("says on the log why $t did nothing", (command) => {
    const instrument = createInstrument(manualClock());
    instrument.send({ t: "source.add", source: "a", name: "A" });
    const events: Event[] = [];
    instrument.on((event) => {
      events.push(event);
    });
    instrument.send(command);
    expect(errorsIn(events)).toEqual([`no audio host: ${command.t} needs an AudioContext`]);
    expect(instrument.probe().sources.a).toMatchObject({ playing: false, source: null });
  });
});

describe("a voice the graph will not build", () => {
  it("leaves the source list and the log as they were", () => {
    const instrument = createInstrument(manualClock(), () =>
      silentEngine({
        addSource: () => {
          throw new Error("voice refused");
        },
      }),
    );
    const events: Event[] = [];
    instrument.on((event) => {
      events.push(event);
    });
    expect(() => {
      instrument.send({ t: "source.add", source: "a", name: "A" });
    }).toThrow(/voice refused/u);
    expect(instrument.probe().sourceList).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe("the elapsed run", () => {
  it("returns to nought at a rewind without moving the clock", () => {
    const clock = manualClock(0);
    const instrument = createInstrument(clock);
    clock.set(90);
    expect(instrument.probe().at).toBe(90);

    instrument.send({ t: "session.rewind" });
    expect(instrument.probe().at).toBe(0);
    // The clock every envelope is stamped against is not rewound, and cannot be.
    expect(instrument.stats().at).toBe(90);
    expect(instrument.ring().filter(({ t }) => t === "session.rewound")).toHaveLength(1);

    clock.set(120);
    expect(instrument.probe().at).toBe(30);
  });
});

describe("the per-frame reads with no engine", () => {
  it("read zeros, refilled into one object per source", () => {
    const instrument = createInstrument(manualClock());
    instrument.send({ t: "source.add", source: "a", name: "A" });
    const read = instrument.peek("a");
    expect(read).toMatchObject({ position: 0, meter: 0 });
    expect(instrument.peek("a")).toBe(read);
    expect(instrument.peek(null)).not.toBe(read);
    expect(instrument.masterPeek()).toEqual({ left: 0, right: 0, level: 0 });
    expect(instrument.stats()).toMatchObject({ context: "none", audioLoad: null, bufferMb: 0 });
  });

  it("refuse a removed source, whose scratch would otherwise still answer", () => {
    const instrument = createInstrument(manualClock());
    instrument.send({ t: "source.add", source: "a", name: "A" });
    instrument.peek("a");
    instrument.send({ t: "source.remove", source: "a" });
    expect(() => instrument.peek("a")).toThrow(/no source a/u);
  });
});

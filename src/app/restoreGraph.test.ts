/**
 * A whole replacement graph prepared beside the live one, on the real engine over the fake host:
 * what it reads, what it builds, what its commit reports and what its discard releases (0010).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { emptySourcePeek } from "@/audio/sourcePeek";
import { hostContext } from "@/audio/sourceDouble";
import { paramKey } from "@/audio/params";
import { GEN_SECS } from "@/lib/waveform";
import { sessionSnapshot, type Session } from "@/state/session";

import type { Engine } from "./audioEngine";
import { manualClock } from "./clock";
import { createAudioEngine } from "./engine";
import type { Event } from "./events";
// One over the cap, and it is the instrument every case drives.
// oxlint-disable-next-line import/max-dependencies
import { createInstrument } from "./facade";

/** An instrument on the real engine, with source `a` playing a tone. */
function fixture() {
  const host = hostContext();
  vi.stubGlobal("AudioWorkletNode", host.Reporter);
  let engine: Engine | null = null;
  const instrument = createInstrument(manualClock(), (store, emit) => {
    engine = createAudioEngine(host.context, store, emit, null);
    return engine;
  });
  const built = (): Engine => {
    if (engine === null) throw new Error("the instrument built no engine");
    return engine;
  };
  instrument.send({ t: "source.add", source: "a", name: "A" });
  instrument.send({ t: "source.load", source: "a", ref: { gen: "sine" } });
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  /** Make source `a`'s voice report that it started, as the audio thread would. */
  const sounding = (index: number): void => {
    instrument.send({ t: "source.play", source: "a" });
    const reporter = host.reporters[index];
    const plan = reporter?.plans.at(-1);
    if (reporter === undefined || plan === null || plan === undefined) throw new Error("no plan");
    reporter.report({ t: "started", id: plan.id, at: plan.startTime, offset: plan.offset });
  };
  return { host, instrument, engine: built(), events, sounding };
}

const LANE = [
  { at: 0, value: 0.25 },
  { at: 1, value: 0.75 },
];

/** The fixture's session dressed with a muted second source on a blob, lanes and a rack. */
function target(instrument: ReturnType<typeof fixture>["instrument"]): Session {
  const session = sessionSnapshot(instrument.probe());
  session.sourceList.push({ id: "b", name: "B" });
  session.sources.b = {
    params: { "source.gain": 0.5 },
    automation: { "source.gain": LANE },
    laneBounds: {},
    effects: [
      {
        id: "t",
        effect: "trim",
        bypassed: true,
        params: { "trim.gain": 1.5 },
        automation: { "trim.gain": LANE },
        laneBounds: {},
      },
    ],
    source: { blobId: "b-audio" },
    muted: true,
  };
  return session;
}

/** Bytes the fake decodes to a tenth of a second, one frame per byte at 48 kHz. */
const tenthOfASecond = (): Promise<ArrayBuffer> => Promise.resolve(new ArrayBuffer(4800));

afterEach(() => {
  vi.unstubAllGlobals();
});

// Each case keeps its own prepare-and-commit timeline visible from fixture to assertion.
// oxlint-disable-next-line max-lines-per-function
describe("a restore prepared beside the live graph", () => {
  it("builds every source, reads a blob it has not decoded, and swaps in on commit", async () => {
    const { host, instrument, engine } = fixture();
    const read = vi.fn((_id: string) => Promise.resolve<ArrayBuffer | null>(new ArrayBuffer(4800)));
    const prepared = await engine.prepareRestore(target(instrument), read);
    expect(read.mock.calls).toEqual([["b-audio"]]);
    expect(prepared.durations).toEqual({ a: GEN_SECS, b: 0.1 });
    // Beside, not instead: the live voice is the first reporter and two more stand ready.
    expect(host.reporters).toHaveLength(3);
    // The mute is a gain ramped to nought on the prepared chain.
    expect(host.gains.some((gain) => gain.gain.ramps.at(-1)?.[0] === 0)).toBe(true);

    prepared.commit();
    // The store is the caller's to replace; the graph is now the prepared one.
    const peek = emptySourcePeek();
    engine.peek("b", peek);
    expect(new Set(peek.automation.keys())).toEqual(
      new Set([paramKey(null, "source.gain"), paramKey("t", "trim.gain")]),
    );
  });

  it("asks for no bytes the host has already decoded", async () => {
    const { instrument, engine } = fixture();
    await engine.loadBlob("a", "b-audio", tenthOfASecond, () => true);
    const again = vi.fn(() => Promise.resolve<ArrayBuffer | null>(null));
    const prepared = await engine.prepareRestore(target(instrument), again);
    expect(again).not.toHaveBeenCalled();
    prepared.discard();
  });

  it("refuses a session whose bytes are not there, and leaves the live graph alone", async () => {
    const { host, instrument, engine, events } = fixture();
    await expect(
      engine.prepareRestore(target(instrument), () => Promise.resolve(null)),
    ).rejects.toThrow("missing blob: b-audio");
    // Every voice it built is released, and the live one still answers.
    expect(host.reporters).toHaveLength(3);
    instrument.send({ t: "source.play", source: "a" });
    expect(host.reporters[0]?.plans.at(-1)).not.toBeNull();
    expect(events.filter(({ t }) => t === "error")).toEqual([]);
  });

  it("reports a stop for a sounding voice it replaces, unless that source is restarting", async () => {
    const plain = fixture();
    plain.sounding(0);
    const replaced = await plain.engine.prepareRestore(
      sessionSnapshot(plain.instrument.probe()),
      () => Promise.resolve(null),
    );
    replaced.commit();
    expect(plain.events.filter(({ t }) => t === "source.stopped")).toMatchObject([
      { source: "a", reason: "command" },
    ]);

    const carried = fixture();
    carried.sounding(0);
    const restarting = await carried.engine.prepareRestore(
      sessionSnapshot(carried.instrument.probe()),
      () => Promise.resolve(null),
    );
    restarting.commit(new Set(["a"]));
    expect(carried.events.filter(({ t }) => t === "source.stopped")).toEqual([]);
    expect(carried.instrument.probe().sources.a?.playing).toBe(true);
  });

  it("settles once: a commit after a discard throws, and a discard after a commit is nothing", async () => {
    const { instrument, engine } = fixture();
    const session = sessionSnapshot(instrument.probe());
    const discarded = await engine.prepareRestore(session, () => Promise.resolve(null));
    discarded.discard();
    expect(() => {
      discarded.commit();
    }).toThrow("already settled");
    const committed = await engine.prepareRestore(session, () => Promise.resolve(null));
    committed.commit();
    committed.discard();
    expect(() => {
      committed.commit();
    }).toThrow("already settled");
  });
});

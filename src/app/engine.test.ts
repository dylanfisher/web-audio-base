/**
 * The audio host's own contract, driven by commands: what the graph's start and stop reports
 * write on the session, and what a restart (a seek on a playing source) does not write (0006).
 * The one place the real engine runs, against the fake host context, because the reports under
 * test come from the voice rather than from a double.
 */
// One fake host plus the cases it exists for; a second file would need a second copy of the
// fixture above, which is why this one is over the soft cap.
// oxlint-disable max-lines
import { afterEach, describe, expect, it, vi } from "vitest";

import { emptyMasterPeek } from "@/audio/context";
import { emptySourcePeek } from "@/audio/sourcePeek";
import { hostContext } from "@/audio/sourceDouble";
import { AUTOMATION_REARM_SECS, LOOKAHEAD_SECS } from "@/audio/transport";
import { GEN_SECS } from "@/lib/waveform";

import type { AudioEngine } from "./audioEngine";
import { manualClock } from "./clock";
import { createAudioEngine } from "./engine";
import type { Event } from "./events";
// One over the cap, and it is the clock the instrument is built on: every case drives it.
// oxlint-disable-next-line import/max-dependencies
import { createInstrument } from "./facade";

/** One source, `a`, loaded with a tone, on the real engine over the fake host. */
function fixture(resume: (() => Promise<void>) | null = null) {
  const host = hostContext();
  vi.stubGlobal("AudioWorkletNode", host.Reporter);
  const engines: AudioEngine[] = [];
  const instrument = createInstrument(manualClock(), (store, emit) => {
    const built = createAudioEngine(host.context, store, emit, resume);
    engines.push(built);
    return built;
  });
  const engine = engines[0];
  if (engine === undefined) throw new Error("the instrument built no engine");
  instrument.send({ t: "source.add", source: "a", name: "A" });
  instrument.send({ t: "source.load", source: "a", ref: { gen: "sine", hz: 440 } });
  const events: Event[] = [];
  instrument.on((event) => {
    events.push(event);
  });
  const reporter = () => {
    const found = host.reporters[0];
    if (found === undefined) throw new Error("the engine built no reporter");
    return found;
  };
  /** The plan the voice posted last, which a report must name. */
  const plan = () => {
    const found = reporter().plans.at(-1);
    if (found === null || found === undefined) throw new Error("no plan is standing");
    return found;
  };
  /** What the audio thread says when the plan it was handed starts sounding. */
  const confirmStart = (): void => {
    const { id, startTime, offset } = plan();
    reporter().report({ t: "started", id, at: startTime, offset });
  };
  const stops = () => events.filter((event) => event.t === "source.stopped");
  return { host, instrument, engine, events, plan, reporter, confirmStart, stops };
}

/** Enough microtask turns for a read, its decode and the write that follows them. */
const settle = async (): Promise<void> => {
  for (let remaining = 30; remaining > 0; remaining--) {
    // oxlint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};

/** Bytes the fake decodes to a tenth of a second, one frame per byte at 48 kHz. */
const tenthOfASecond = () => Promise.resolve(new ArrayBuffer(4800));
/** Bytes that decode to a buffer of no frames: a truncated import, or a file that is headers. */
const noFrames = () => Promise.resolve(new ArrayBuffer(0));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a load", () => {
  it("records the generated length and says so on the log", () => {
    const { instrument } = fixture();
    expect(instrument.probe().sources.a).toMatchObject({
      source: { gen: "sine", hz: 440 },
      duration: GEN_SECS,
      playing: false,
      paused: null,
    });
    expect(instrument.ring().filter(({ t }) => t === "source.loaded")).toMatchObject([
      { source: "a", duration: GEN_SECS },
    ]);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("playing is the graph's report, and nothing else", () => {
  it("reads as playing only once the audio thread says the plan started", () => {
    const { instrument, events, plan, confirmStart } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    expect(instrument.probe().sources.a?.playing).toBe(false);
    expect(plan().startTime).toBe(LOOKAHEAD_SECS);

    confirmStart();

    expect(instrument.probe().sources.a?.playing).toBe(true);
    // Stamped with the plan's own time, never the main thread's.
    expect(events).toMatchObject([
      { t: "source.started", source: "a", offset: 0, at: LOOKAHEAD_SECS },
    ]);
  });

  it("stops reading as playing when the buffer runs out, and says it ended", () => {
    const { instrument, reporter, plan, confirmStart, stops } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    const { id, endsAt } = plan();
    reporter().report({ t: "ended", id, at: endsAt });

    expect(instrument.probe().sources.a?.playing).toBe(false);
    // Stamped, like the start, with the time the audio thread reported, not when it arrived.
    expect(stops()).toMatchObject([{ source: "a", reason: "ended", at: endsAt }]);
  });

  it("holds the playhead at a pause, and the next play carries on from it", () => {
    const { host, instrument, plan, confirmStart, stops } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    host.now(LOOKAHEAD_SECS + 1.5);

    instrument.send({ t: "source.play.toggle", source: "a" });

    expect(instrument.probe().sources.a).toMatchObject({ playing: false, paused: 1.5 });
    expect(stops()).toMatchObject([{ reason: "paused" }]);
    instrument.send({ t: "source.play.toggle", source: "a" });
    expect(plan().offset).toBe(1.5);
    confirmStart();
    expect(instrument.probe().sources.a).toMatchObject({ playing: true, paused: null });
  });

  it("holds what a pause inside a play's lookahead holds, though nothing sounded to say so", () => {
    const { host, instrument, confirmStart } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    host.now(LOOKAHEAD_SECS + 1.5);
    instrument.send({ t: "source.pause", source: "a" });
    expect(instrument.probe().sources.a?.paused).toBe(1.5);

    // Play, seek and pause again, all inside the new plan's lookahead: no start is ever
    // reported, so no stop is either, and the session must still hold what the voice holds.
    instrument.send({ t: "source.play", source: "a" });
    instrument.send({ t: "source.seek", source: "a", position: 4 });
    instrument.send({ t: "source.pause", source: "a" });

    expect(instrument.probe().sources.a).toMatchObject({ playing: false, paused: 4 });
    expect(instrument.peek("a").position).toBe(4);
  });

  it("forgets the playhead at a stop, whether or not anything sounded to report it", () => {
    const { instrument } = fixture();
    instrument.send({ t: "source.seek", source: "a", position: 2 });
    expect(instrument.probe().sources.a?.paused).toBe(2);
    instrument.send({ t: "source.stop", source: "a" });
    expect(instrument.probe().sources.a?.paused).toBeNull();
  });

  it("reports the stop of a source removed while it sounds, before the remove", () => {
    const { instrument, events, confirmStart } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    instrument.send({ t: "source.remove", source: "a" });
    expect(events.map(({ t }) => t)).toEqual([
      "source.started",
      "source.stopped",
      "source.removed",
    ]);
  });
});

// One flat list of this subject's pinned cases: the length is how many are pinned, not logic.
// oxlint-disable-next-line max-lines-per-function
describe("a seek through the graph", () => {
  it("keeps a playing source playing across the restart it schedules", () => {
    const { instrument, plan, confirmStart, stops } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();

    instrument.send({ t: "source.seek", source: "a", position: 1.25 });

    // Inside the new plan's lookahead: the old one is torn down and the new one has not reported.
    expect(instrument.probe().sources.a?.playing).toBe(true);
    expect(plan().offset).toBe(1.25);
    confirmStart();
    expect(instrument.probe().sources.a?.playing).toBe(true);
    expect(stops()).toEqual([]);
  });

  it("still stops the source when something stops it after a seek", () => {
    const { instrument, confirmStart, stops } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    instrument.send({ t: "source.seek", source: "a", position: 1.25 });
    confirmStart();

    instrument.send({ t: "source.stop", source: "a" });

    expect(instrument.probe().sources.a?.playing).toBe(false);
    expect(stops()).toMatchObject([{ source: "a", reason: "command" }]);
  });

  it.each([
    { name: "stopped", command: { t: "source.stop", source: "a" } as const },
    { name: "paused", command: { t: "source.play.toggle", source: "a" } as const },
    {
      name: "loaded over",
      command: { t: "source.load", source: "a", ref: { gen: "noise" } } as const,
    },
  ])("stops reading as playing when it is $name inside the seek's lookahead", ({ command }) => {
    const { instrument, confirmStart, stops } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    instrument.send({ t: "source.seek", source: "a", position: 1.25 });

    instrument.send(command);

    expect(instrument.probe().sources.a?.playing).toBe(false);
    expect(stops()).toHaveLength(1);
  });

  it("holds the new position on a stopped source, which stays stopped", () => {
    const { instrument, stops } = fixture();
    instrument.send({ t: "source.seek", source: "a", position: 9 });
    // Clamped by the graph to what is loaded.
    expect(instrument.probe().sources.a).toMatchObject({ playing: false, paused: GEN_SECS });
    expect(stops()).toEqual([]);
  });
});

describe("stored bytes", () => {
  it("decodes one blob once for every source that loads it", async () => {
    const { instrument, engine } = fixture();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    let reads = 0;
    const read = () => {
      reads++;
      return Promise.resolve(new ArrayBuffer(4800));
    };

    await expect(engine.loadBlob("a", "blob-1", read, () => true)).resolves.toBe(0.1);
    await expect(engine.loadBlob("b", "blob-1", read, () => true)).resolves.toBe(0.1);

    expect(reads).toBe(1);
    expect(engine.bufferBytes()).toBe(4800 * 4);
    expect(instrument.stats().bufferMb).toBe((4800 * 4) / (1024 * 1024));
  });

  it("lands nowhere when a later load has overtaken it", async () => {
    const { instrument, engine } = fixture();
    instrument.send({ t: "source.seek", source: "a", position: 1 });
    await expect(engine.loadBlob("a", "blob-1", tenthOfASecond, () => false)).resolves.toBeNull();
    expect(instrument.probe().sources.a?.paused).toBe(1);
  });

  it("refuses bytes that decode to no frames, and leaves the source as it was", async () => {
    const { instrument, engine } = fixture();
    await expect(engine.loadBlob("a", "empty", noFrames, () => true)).rejects.toThrow(/no frames/u);
    await settle();
    expect(instrument.probe().sources.a).toMatchObject({ duration: GEN_SECS });
  });
});

describe("the unlock gate", () => {
  it("resumes a suspended context on a play, and says so when it cannot", async () => {
    const resume = vi.fn(() => Promise.reject(new Error("no gesture yet")));
    const { host, instrument, events } = fixture(resume);
    Object.assign(host.context, { state: "suspended" });

    instrument.send({ t: "source.play", source: "a" });
    await settle();

    expect(resume).toHaveBeenCalledTimes(1);
    expect(events).toMatchObject([{ t: "error", detail: /audio could not start: .*no gesture/u }]);
  });

  it("asks nothing of a context that is already running", () => {
    const resume = vi.fn(() => Promise.resolve());
    const { instrument } = fixture(resume);
    instrument.send({ t: "source.play", source: "a" });
    expect(resume).not.toHaveBeenCalled();
  });
});

describe("the per-frame reads", () => {
  it("reads a source's playhead through the facade's one scratch object", () => {
    const { host, instrument, confirmStart } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    host.now(LOOKAHEAD_SECS + 0.5);
    const read = instrument.peek("a");
    expect(read.position).toBeCloseTo(0.5);
    expect(instrument.peek("a")).toBe(read);
    expect(() => instrument.peek("ghost")).toThrow(/no source ghost/u);
  });

  it("reads the master rack and the whole output, each into its own object", () => {
    const { engine, instrument } = fixture();
    const master = emptySourcePeek();
    master.position = 3;
    engine.peek(null, master);
    expect(master.position).toBe(0);
    const out = emptyMasterPeek();
    engine.masterPeek(out);
    expect(out).toEqual({ left: 0, right: 0, level: 0 });
    expect(instrument.masterPeek()).toBe(instrument.masterPeek());
  });
});

describe("the audio thread's load", () => {
  it("is measured only while asked for, and null again once it is not", () => {
    const host = hostContext();
    vi.stubGlobal("AudioWorkletNode", host.Reporter);
    let update: ((event: { averageLoad: number }) => void) | null = null;
    const capacity = {
      addEventListener: (_type: string, listener: (event: { averageLoad: number }) => void) => {
        update = listener;
      },
      start: vi.fn(),
      stop: vi.fn(),
    };
    Object.assign(host.context, { renderCapacity: capacity });
    const instrument = createInstrument(manualClock(), (store, emit) =>
      createAudioEngine(host.context, store, emit, null),
    );
    const say = (averageLoad: number) => {
      if (update === null) throw new Error("nothing listens for the load");
      update({ averageLoad });
    };

    say(0.4);
    expect(instrument.stats().audioLoad).toBeNull();
    instrument.measureRenderLoad(true);
    say(0.25);
    expect(instrument.stats().audioLoad).toBe(0.25);
    expect(capacity.start).toHaveBeenCalledTimes(1);
    instrument.measureRenderLoad(false);
    expect(instrument.stats().audioLoad).toBeNull();
    expect(capacity.stop).toHaveBeenCalledTimes(1);
  });
});

describe("a mute", () => {
  it("ramps a gain of the source's chain to nothing, and leaves the transport alone", () => {
    const { host, instrument, plan, confirmStart } = fixture();
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    const before = plan();
    const ramped = () => host.gains.filter(({ gain }) => gain.ramps.some(([value]) => value === 0));
    expect(ramped()).toEqual([]);

    instrument.send({ t: "source.mute", source: "a", muted: true });

    expect(ramped()).toHaveLength(1);
    expect(instrument.probe().sources.a?.playing).toBe(true);
    expect(plan()).toBe(before);
  });
});

describe("racks through the real graph", () => {
  it("builds an instance on a source and on the master, each through its own rack", () => {
    const { host, instrument, engine } = fixture();
    const gains = host.gains.length;
    instrument.send({ t: "effect.add", source: "a", id: "own", effect: "trim" });
    instrument.send({ t: "effect.add", source: null, id: "bus", effect: "trim" });
    // One gain stage per trim, and the master's rack holds exactly its own.
    expect(host.gains).toHaveLength(gains + 2);
    instrument.send({
      t: "param.set",
      source: null,
      instance: "bus",
      param: "trim.gain",
      value: 2,
    });
    expect(host.gains.at(-1)?.gain.ramps.at(-1)?.[0]).toBe(2);
    expect(() => {
      engine.setParam(null, null, "trim.gain", 1);
    }).toThrow(/master rack holds no parameter of its own/u);
  });

  it("silences by standing every instance up again on fresh nodes, at the session's values", () => {
    const { host, instrument } = fixture();
    instrument.send({ t: "effect.add", source: "a", id: "own", effect: "trim" });
    instrument.send({ t: "effect.add", source: null, id: "bus", effect: "trim" });
    instrument.send({
      t: "param.set",
      source: "a",
      instance: "own",
      param: "trim.gain",
      value: 0.5,
    });
    instrument.send({ t: "effect.bypass", source: null, instance: "bus", bypassed: true });
    const gains = host.gains.length;
    const session = JSON.stringify(instrument.state.getState());

    instrument.send({ t: "session.silence" });

    const rebuilt = host.gains.slice(gains);
    expect(rebuilt).toHaveLength(2);
    // A fresh instance is built at its stored value, which is where its gain starts.
    expect(rebuilt[0]?.gain.value).toBe(0.5);
    expect(JSON.stringify(instrument.state.getState())).toBe(session);
  });
});

describe("a lane through the real graph", () => {
  it("is armed on the master's clock squeezed into its window", () => {
    const { host, instrument } = fixture();
    instrument.send({ t: "effect.add", source: null, id: "bus", effect: "trim" });
    const trim = host.gains.at(-1);
    instrument.send({
      t: "automation.set",
      source: null,
      instance: "bus",
      param: "trim.gain",
      points: [
        { at: 0, value: 0 },
        { at: 1, value: 2 },
      ],
    });
    instrument.send({
      t: "automation.bounds",
      source: null,
      instance: "bus",
      param: "trim.gain",
      bounds: { min: 0.5, max: 1.5 },
    });
    const aimed = new Set(trim?.gain.ramps.map(([value]) => value));
    expect(aimed.has(1.5)).toBe(true);
    // The session keeps the gesture; only the graph hears it squeezed.
    expect(instrument.probe().master.effects[0]?.automation["trim.gain"]?.at(-1)?.value).toBe(2);
  });
});

describe("what an offline host asks of the engine", () => {
  it("arms every lane it holds, a source's and the master's, on demand", () => {
    vi.useFakeTimers();
    const { host, instrument, engine, confirmStart } = fixture();
    const lane = [
      { at: 0, value: 0 },
      { at: 1, value: 2 },
    ];
    instrument.send({ t: "effect.add", source: "a", id: "t", effect: "trim" });
    const onSource = host.gains.at(-1);
    instrument.send({ t: "effect.add", source: null, id: "bus", effect: "trim" });
    const onMaster = host.gains.at(-1);
    for (const source of ["a", null]) {
      const instance = source === null ? "bus" : "t";
      instrument.send({ t: "automation.set", source, instance, param: "trim.gain", points: lane });
    }
    instrument.send({ t: "source.play", source: "a" });
    confirmStart();
    const armed = () => [onSource?.gain.ramps.length ?? 0, onMaster?.gain.ramps.length ?? 0];
    const before = armed();
    // No interval fires while an offline context renders, so the clock moves with no tick.
    host.now(AUTOMATION_REARM_SECS);
    engine.armAutomation();
    const after = armed();
    vi.useRealTimers();
    expect(after[0]).toBeGreaterThan(before[0] ?? 0);
    expect(after[1]).toBeGreaterThan(before[1] ?? 0);
  });

  it("says the reports are in only once every voice's reporter has answered", async () => {
    const { host, instrument, engine } = fixture();
    instrument.send({ t: "source.add", source: "b", name: "B" });
    let drained = false;
    const synced = (async () => {
      await engine.syncReports();
      drained = true;
    })();
    const [first, second] = host.reporters;
    first?.answerSyncs();
    await settle();
    expect(drained).toBe(false);
    second?.answerSyncs();
    await synced;
    expect(drained).toBe(true);
  });
});

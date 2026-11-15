import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { required } from "./effects/rackFake";
import { effectParamDefaults, paramKey } from "./params";
import { fakeBuffer } from "./sourceDouble";
import { emptySourcePeek } from "./sourcePeek";
import { HARNESS_SECS, sourceHarness } from "./sourceHarness";
import { AUTOMATION_REARM_SECS, LOOKAHEAD_SECS } from "./transport";

const ONE_SECOND = [
  { at: 0, value: 0 },
  { at: 1, value: 1 },
];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("playing a source", () => {
  it("starts a lookahead from now, from the top, through the chain, and tells the reporter", () => {
    const { voice, plans, sources, gains, now } = sourceHarness();
    now(2);
    voice.play();
    const source = required(sources, 0);
    expect(source.started).toEqual([[2 + LOOKAHEAD_SECS, 0]]);
    // The chain's own input is the rack's, the third gain it builds (src/audio/chain.ts).
    expect([...source.connections]).toEqual([required(gains, 2)]);
    expect(plans.at(-1)).toMatchObject({
      startTime: 2 + LOOKAHEAD_SECS,
      offset: 0,
      endsAt: 2 + LOOKAHEAD_SECS + HARNESS_SECS,
    });
    expect(voice.planned()).toBe(true);
  });

  it("reports the start the audio thread reports, and a stop when stopped", () => {
    const { voice, plans, sources, start, starts, stops } = sourceHarness();
    voice.play();
    start();
    expect(starts).toEqual([[LOOKAHEAD_SECS, 0]]);
    voice.stop();
    expect(stops).toEqual([{ reason: "command", held: null }]);
    expect(plans.at(-1)).toBeNull();
    expect(required(sources, 0).stops).toBe(1);
    expect(required(sources, 0).connections.size).toBe(0);
    expect(voice.planned()).toBe(false);
  });

  it("reports nothing for a play stopped inside its lookahead, which never sounded", () => {
    const { voice, stops } = sourceHarness();
    voice.play();
    voice.stop();
    expect(stops).toEqual([]);
  });
});

describe("a source that runs out", () => {
  it("stops on the reporter's end, which no stop was asked for, and plays again from the top", () => {
    const { voice, plans, sources, start, report, stops } = sourceHarness();
    voice.play();
    start();
    const plan = plans.at(-1);
    if (plan === null || plan === undefined) throw new Error("no plan");
    report({ t: "ended", id: plan.id, at: plan.endsAt });
    expect(stops).toEqual([{ reason: "ended", held: null }]);
    expect(required(sources, 0).stops).toBe(0);
    voice.play();
    expect(required(sources, 1).started[0]?.[1]).toBe(0);
  });

  it("drops a report from a plan it no longer holds", () => {
    const { voice, plans, report, starts } = sourceHarness();
    voice.play();
    const stale = plans.at(-1);
    if (stale === null || stale === undefined) throw new Error("no plan");
    voice.seek(1);
    report({ t: "started", id: stale.id, at: stale.startTime, offset: 0 });
    expect(starts).toEqual([]);
  });

  it("refuses to play or seek with nothing loaded", () => {
    const { voice } = sourceHarness(false);
    expect(voice.loaded()).toBeNull();
    expect(() => {
      voice.play();
    }).toThrow(/nothing loaded/u);
    expect(() => voice.seek(1)).toThrow(/nothing loaded/u);
  });
});

describe("pausing and seeking", () => {
  it("holds the playhead at a pause and resumes from it", () => {
    const { voice, sources, start, stops, now } = sourceHarness();
    voice.play();
    start();
    now(LOOKAHEAD_SECS + 1.5);
    voice.pause();
    expect(stops).toEqual([{ reason: "paused", held: 1.5 }]);
    const peek = emptySourcePeek();
    voice.peek(peek);
    expect(peek.position).toBe(1.5);
    voice.play();
    const [when, offset] = required(required(sources, 1).started, 0);
    expect(when).toBeCloseTo(LOOKAHEAD_SECS * 2 + 1.5);
    expect(offset).toBe(1.5);
  });

  it("holds where a play would have started for a pause inside its lookahead", () => {
    const { voice, sources, stops } = sourceHarness();
    voice.seek(2);
    voice.play();
    // No stop is reported for a play that never sounded, so the return is the only word of it.
    expect(voice.pause()).toBe(2);
    expect(stops).toEqual([]);
    expect(voice.pause()).toBeNull();
    voice.play();
    expect(required(sources, 1).started[0]?.[1]).toBe(2);
  });
});

describe("a restart", () => {
  it("restarts a playing source from the seek with no stop between, and one stop after", () => {
    const { voice, sources, start, starts, stops } = sourceHarness();
    voice.play();
    start();
    expect(voice.seek(3)).toBe(3);
    expect(stops).toEqual([]);
    expect(required(sources, 0).stops).toBe(1);
    expect(required(sources, 1).started).toEqual([[LOOKAHEAD_SECS, 3]]);
    start();
    expect(starts).toEqual([
      [LOOKAHEAD_SECS, 0],
      [LOOKAHEAD_SECS, 3],
    ]);
    voice.stop();
    expect(stops).toEqual([{ reason: "command", held: null }]);
  });

  it("still reports the stop of a restart halted inside its lookahead, since it sounded", () => {
    const { voice, start, stops } = sourceHarness();
    voice.play();
    start();
    voice.play();
    voice.stop();
    expect(stops).toEqual([{ reason: "command", held: null }]);
  });
});

describe("seeking, loading and letting go", () => {
  it("clamps a seek to the buffer, and a stopped seek is where the next play begins", () => {
    const { voice, sources } = sourceHarness();
    expect(voice.seek(-1)).toBe(0);
    expect(voice.seek(9)).toBe(HARNESS_SECS);
    voice.seek(1.25);
    voice.play();
    expect(required(sources, 0).started[0]?.[1]).toBe(1.25);
  });

  it("halts on a load, a stop forgets the playhead, and a dispose halts and lets go", () => {
    const { voice, start, stops, sources } = sourceHarness();
    voice.seek(2);
    voice.stop();
    voice.play();
    expect(required(sources, 0).started[0]?.[1]).toBe(0);
    start();
    voice.load(fakeBuffer(HARNESS_SECS));
    expect(stops).toEqual([{ reason: "command", held: null }]);
    voice.play();
    start();
    voice.dispose(false);
    expect(stops).toHaveLength(2);
  });
});

describe("a source's lanes", () => {
  it("lays nothing while stopped, arms on play, and freezes its phase at a pause", () => {
    const { voice, gains, start, now } = sourceHarness();
    const fader = required(gains, 0).gain;
    voice.setAutomation(null, "source.gain", [...ONE_SECOND, { at: 2, value: 0 }], 1);
    expect(fader.ramps).toEqual([]);
    voice.play();
    start();
    expect(fader.ramps.length).toBeGreaterThan(0);
    now(LOOKAHEAD_SECS + 0.5);
    voice.pause();
    now(10);
    const peek = emptySourcePeek();
    voice.peek(peek);
    expect(peek.automation.get(paramKey(null, "source.gain"))).toBeCloseTo(0.5);
  });

  it("re-arms on a tick while playing with a lane held, and stops ticking at a halt", () => {
    const { voice, gains, now } = sourceHarness();
    voice.setAutomation(null, "source.gain", ONE_SECOND, 1);
    voice.play();
    expect(vi.getTimerCount()).toBe(1);
    const before = required(gains, 0).gain.ramps.length;
    now(AUTOMATION_REARM_SECS);
    vi.advanceTimersByTime(AUTOMATION_REARM_SECS * 1000);
    expect(required(gains, 0).gain.ramps.length).toBeGreaterThan(before);
    voice.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("forgets an instance's lanes when the instance is removed", () => {
    const { voice } = sourceHarness();
    voice.addEffect("t1", "trim", effectParamDefaults("trim"));
    voice.setAutomation("t1", "trim.gain", ONE_SECOND, 1);
    voice.play();
    voice.removeEffect("t1");
    const peek = emptySourcePeek();
    voice.peek(peek);
    expect(peek.automation.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

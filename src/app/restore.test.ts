// The one restoration order, from the source list through every stage to the active source, and
// the live state a checkpoint becomes (0010).
import { describe, expect, it } from "vitest";

import { effectParamDefaults } from "@/audio/params";
import { sessionSnapshot, type SessionEffect } from "@/state/session";
import {
  activateSource,
  addSource,
  createSessionStore,
  patchRack,
  patchSource,
} from "@/state/store";

import type { Command } from "./commands";
import { manualClock } from "./clock";
import { createInstrument } from "./facade";
import { restorationCommands, restoredSessionState } from "./restore";

const trim = (id: string, rest: Partial<SessionEffect> = {}): SessionEffect => ({
  id,
  effect: "trim",
  bypassed: false,
  params: effectParamDefaults("trim"),
  automation: {},
  laneBounds: {},
  ...rest,
});

const LANE = [
  { at: 0, value: 0.25 },
  { at: 1, value: 0.75 },
];

/** Two sources, a dressed rack on the first, a master instance, and the second active. */
function dressed() {
  const store = createSessionStore();
  addSource(store, "a", "First");
  addSource(store, "b", "Second");
  patchSource(store, "a", {
    source: { gen: "sine" },
    params: { "source.gain": 0.5 },
    automation: { "source.gain": LANE },
    laneBounds: { "source.gain": { min: 0.25, max: 1 } },
    muted: true,
    effects: [
      trim("t1", { params: { "trim.gain": 1.5 } }),
      trim("t2", {
        bypassed: true,
        automation: { "trim.gain": LANE },
        laneBounds: { "trim.gain": { min: 0.5, max: 1.5 } },
      }),
    ],
  });
  patchSource(store, "b", { source: { blobId: "b-audio" } });
  patchRack(store, null, [trim("m", { params: { "trim.gain": 0.75 } })]);
  activateSource(store, "b");
  return store;
}

const kinds = (commands: readonly Command[]) => commands.map(({ t }) => t);

// Each case keeps one whole order visible; split, which assertion belongs to which stage is lost.
// oxlint-disable-next-line max-lines-per-function
describe("the restoration order", () => {
  // The whole order in one case; split, which assertion belongs to which stage is lost.
  // oxlint-disable-next-line max-lines-per-function
  it("adds every source, then runs each stage across all of them, then the master, then activates", () => {
    const commands = restorationCommands(sessionSnapshot(dressed().getState()));
    expect(commands.slice(0, 2)).toEqual([
      { t: "source.add", source: "a", name: "First" },
      { t: "source.add", source: "b", name: "Second" },
    ]);
    // Stage-major: every source loads before any value is set anywhere.
    expect(commands.slice(2, 4)).toEqual([
      { t: "source.load", source: "a", ref: { gen: "sine" } },
      { t: "source.load", source: "b", ref: { blobId: "b-audio" } },
    ]);
    // The sources' half, before the master's rack.
    const master = commands.findIndex((cmd) => cmd.t === "effect.add" && cmd.source === null);
    const order = kinds(commands.slice(0, master));
    const lastAdd = order.lastIndexOf("effect.add");
    const firstBypass = order.indexOf("effect.bypass");
    const firstLane = order.indexOf("automation.set");
    const lastLane = order.lastIndexOf("automation.set");
    const firstBounds = order.indexOf("automation.bounds");
    // An instance's values follow its addition, its bypass follows both, a lane follows the value
    // it hands back to, and a window follows the lane it is beside.
    expect(order.indexOf("effect.add")).toBeGreaterThan(order.indexOf("param.set"));
    expect(lastAdd).toBeLessThan(firstBypass);
    expect(firstBypass).toBeLessThan(firstLane);
    expect(lastLane).toBeLessThan(firstBounds);
    expect(order.indexOf("source.mute")).toBeGreaterThan(order.lastIndexOf("automation.bounds"));
    // Only what differs from a fresh source is said: one bypass, one mute.
    expect(commands.filter(({ t }) => t === "effect.bypass")).toEqual([
      { t: "effect.bypass", source: "a", instance: "t2", bypassed: true },
    ]);
    expect(commands.filter(({ t }) => t === "source.mute")).toEqual([
      { t: "source.mute", source: "a", muted: true },
    ]);
    expect(commands.filter(({ t }) => t === "automation.bounds")).toEqual([
      {
        t: "automation.bounds",
        source: "a",
        param: "source.gain",
        bounds: { min: 0.25, max: 1 },
      },
      {
        t: "automation.bounds",
        source: "a",
        instance: "t2",
        param: "trim.gain",
        bounds: { min: 0.5, max: 1.5 },
      },
    ]);
    // The master rack after every source's, addressed with null, and the active source last.
    expect(order.at(-1)).toBe("source.mute");
    expect(commands.slice(master)).toEqual([
      { t: "effect.add", source: null, id: "m", effect: "trim" },
      { t: "param.set", source: null, instance: "m", param: "trim.gain", value: 0.75 },
      { t: "source.activate", source: "b" },
    ]);
  });

  it("restores an empty session to nothing at all", () => {
    expect(restorationCommands(sessionSnapshot(createSessionStore().getState()))).toEqual([]);
  });

  it("rebuilds the session it came from when replayed into a fresh instrument", () => {
    const store = dressed();
    // A blob needs storage this case has none of, so the replay uses a generated source.
    patchSource(store, "b", { source: { gen: "noise" } });
    const session = sessionSnapshot(store.getState());
    const instrument = createInstrument(manualClock());
    for (const cmd of restorationCommands(session)) instrument.send(cmd);
    // With no audio host nothing loads, so the stored refs are the only field left behind.
    const rebuilt = sessionSnapshot(instrument.probe());
    expect({
      ...rebuilt,
      sources: Object.fromEntries(
        Object.entries(rebuilt.sources).map(([id, held]) => [id, { ...held, source: null }]),
      ),
    }).toEqual({
      ...session,
      sources: Object.fromEntries(
        Object.entries(session.sources).map(([id, held]) => [id, { ...held, source: null }]),
      ),
    });
  });
});

describe("a checkpoint as live state", () => {
  it("is the stored session with the durations the graph measured, stopped unless resuming", () => {
    const session = sessionSnapshot(dressed().getState());
    const state = restoredSessionState(session, { a: 2, b: 0 }, new Set(["a"]));
    expect(sessionSnapshot(state)).toEqual(session);
    expect(state.sources.a).toMatchObject({ duration: 2, playing: true, paused: null });
    expect(state.sources.b).toMatchObject({ duration: 0, playing: false, paused: null });
    // A copy: writing through the live state reaches nothing the checkpoint holds.
    expect(state.master.effects).not.toBe(session.master.effects);
    expect(state.sources.a?.effects[0]).not.toBe(session.sources.a?.effects[0]);
  });
});

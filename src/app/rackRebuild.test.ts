// That a rack rebuilt is the rack the session says, in the one order a rebuild may use, and that
// silencing rebuilds every rack there is, the sources' and the master's (0003).
import { describe, expect, it } from "vitest";

import type { SessionEffect } from "@/state/session";
import { addSource, createSessionStore, patchRack } from "@/state/store";

import { rebuildRack, restoreMaster, silenceRacks, type RackBuilder } from "./rackRebuild";

const trim = (id: string, over: Partial<SessionEffect> = {}): SessionEffect => ({
  id,
  effect: "trim",
  bypassed: false,
  params: { "trim.gain": 1 },
  automation: {},
  laneBounds: {},
  ...over,
});

/** A rack that records what it was asked, with the ids it is standing with. */
function fakeRack(name: string, calls: string[], standing: string[] = []) {
  let held = [...standing];
  const rack = {
    held: () => [...held],
    addEffect: (id: string, effect: string) => {
      calls.push(`${name}:add:${id}:${effect}`);
      held.push(id);
      return held.length - 1;
    },
    removeEffect: (id: string) => {
      calls.push(`${name}:remove:${id}`);
      held = held.filter((current) => current !== id);
    },
    setEffectBypass: (id: string, off: boolean) => {
      calls.push(`${name}:bypass:${id}:${String(off)}`);
    },
    setAutomation: (
      id: string,
      param: string,
      lane: readonly { value: number }[],
      base: number,
    ) => {
      calls.push(`${name}:lane:${id}:${param}:${lane.map(({ value }) => value).join(",")}@${base}`);
    },
  } satisfies RackBuilder & { held(): string[] };
  return rack;
}

const LANE = [
  { at: 0, value: 0 },
  { at: 1, value: 2 },
];

describe("a rack emptied and built again", () => {
  it("takes away what it held, stands every instance up, then bypasses, then arms lanes", () => {
    const calls: string[] = [];
    const rack = fakeRack("r", calls, ["one", "two"]);
    rebuildRack(rack, rack.held(), [
      trim("one", { automation: { "trim.gain": LANE } }),
      trim("two", { bypassed: true, params: { "trim.gain": 0.5 } }),
    ]);
    expect(calls).toEqual([
      "r:remove:one",
      "r:remove:two",
      "r:add:one:trim",
      "r:add:two:trim",
      "r:bypass:two:true",
      "r:lane:one:trim.gain:0,2@1",
    ]);
  });

  it("arms a lane squeezed into the window its instance holds it inside", () => {
    const calls: string[] = [];
    const rack = fakeRack("r", calls);
    rebuildRack(
      rack,
      [],
      [
        trim("one", {
          automation: { "trim.gain": LANE },
          laneBounds: { "trim.gain": { min: 0.5, max: 1.5 } },
        }),
      ],
    );
    expect(calls.at(-1)).toBe("r:lane:one:trim.gain:0.5,1.5@1");
  });
});

describe("every rack silenced", () => {
  it("rebuilds each source's rack and then the master's, and moves nothing durable", () => {
    const store = createSessionStore();
    addSource(store, "a", "A");
    addSource(store, "b", "B");
    patchRack(store, "a", [trim("x")]);
    patchRack(store, null, [trim("m")]);
    const before = JSON.stringify(store.getState());
    const calls: string[] = [];
    const voices = [
      ["a", fakeRack("a", calls, ["x"])],
      ["b", fakeRack("b", calls)],
    ] as const;

    silenceRacks(fakeRack("master", calls, ["m"]), voices, store.getState());

    expect(calls).toEqual(["a:remove:x", "a:add:x:trim", "master:remove:m", "master:add:m:trim"]);
    expect(JSON.stringify(store.getState())).toBe(before);
  });
});

describe("the master rack under a restored session", () => {
  it("builds the instances the session holds, then their bypass, then their lanes", () => {
    const calls: string[] = [];
    const rack = fakeRack("m", calls);
    restoreMaster(rack, [], [trim("one"), trim("two", { bypassed: true })]);
    expect(calls).toEqual(["m:add:one:trim", "m:add:two:trim", "m:bypass:two:true"]);
  });

  /**
   * A checkpoint is the whole session, so an undo of a knob on one source reaches this too. There
   * is one master bus, so nothing can be prepared beside it, and a rebuild that ran anyway would
   * cut a master tail on an edit that had nothing to do with it.
   */
  it("leaves a rack that is already what the session says exactly where it stands", () => {
    const calls: string[] = [];
    const rack = fakeRack("m", calls, ["one", "two"]);
    restoreMaster(
      rack,
      [trim("one"), trim("two", { bypassed: true })],
      [trim("one"), trim("two", { bypassed: true })],
    );
    expect(calls).toEqual([]);
  });

  it("rebuilds it whole where one value differs, because a rack is compared as one shape", () => {
    const calls: string[] = [];
    const rack = fakeRack("m", calls, ["one"]);
    restoreMaster(rack, [trim("one")], [trim("one", { params: { "trim.gain": 0.9 } })]);
    expect(calls).toEqual(["m:remove:one", "m:add:one:trim"]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

import { hostContext } from "@/audio/sourceDouble";
import { fakeIndexedDb } from "@/state/fakeIndexedDb";

import { bootInstrument } from "./boot";

const ignore = (): void => {};

/** The fake host with an `audioWorklet` whose every `addModule` waits on a gate the test holds. */
function heldHost() {
  const host = hostContext();
  vi.stubGlobal("AudioWorkletNode", host.Reporter);
  let open: () => void = ignore;
  let refuse: (reason: unknown) => void = ignore;
  const gate = new Promise<void>((resolve, reject) => {
    open = resolve;
    refuse = reject;
  });
  const addModule = vi.fn(() => gate);
  Object.assign(host.context, { audioWorklet: { addModule }, resume: () => Promise.resolve() });
  // oxlint-disable-next-line no-unsafe-type-assertion -- boot asks only for what the fake has
  const ctx = host.context as AudioContext;
  return { ctx, addModule, open, refuse, reporters: host.reporters };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("booting the live instrument", () => {
  it("builds nothing on the context until every worklet is registered", async () => {
    const { ctx, addModule, open, reporters } = heldHost();
    let booted = false;
    const boot = bootInstrument(ctx, fakeIndexedDb()).then((instrument) => {
      booted = true;
      return instrument;
    });
    await Promise.resolve();
    expect(addModule).toHaveBeenCalledTimes(1);
    expect(booted).toBe(false);

    open();
    const instrument = await boot;
    await instrument.ready;
    expect(instrument.stats().context).toBe("running");
    // The engine is the context's: a source added now gets a reporter on it.
    instrument.send({ t: "source.add", source: "a", name: "A" });
    expect(reporters).toHaveLength(1);
  });

  it("opens the database while the worklets load, not after them", async () => {
    const { ctx, open } = heldHost();
    const factory = fakeIndexedDb();
    const opened = vi.spyOn(factory, "open");
    const boot = bootInstrument(ctx, factory);
    await Promise.resolve();
    expect(opened).toHaveBeenCalledWith("web-audio-base", 1);
    open();
    // And the instrument saves into it: a manual save lands there and says so.
    const instrument = await boot;
    await instrument.ready;
    instrument.send({ t: "session.save" });
    await vi.waitFor(() => {
      expect(instrument.ring().at(-1)).toMatchObject({ t: "session.saved", reason: "manual" });
    });
  });

  it("fails when a worklet will not load, and builds no instrument", async () => {
    const { ctx, refuse } = heldHost();
    const boot = bootInstrument(ctx, fakeIndexedDb());
    refuse(new Error("worklet 404"));
    await expect(boot).rejects.toThrow(/worklet 404/u);
  });
});

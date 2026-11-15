/**
 * What `renderOffline` refuses before it builds a context, where its pump stops the render, what
 * it reports while it renders, and what it lets go of when its input throws: the whole of the
 * offline host that is reachable without a browser. What a render sounds like is checked by
 * ./scripts/smoke, against the real context.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { hostContext } from "@/audio/sourceDouble";
import { AUTOMATION_REARM_SECS, RENDER_QUANTUM } from "@/audio/transport";

import type { Command } from "./commands";
import { RENDER_SAMPLE_RATE, renderOffline, renderProgress, renderStops } from "./render";

/** One quantum, in seconds: the finest a render can be stopped at. */
const QUANTUM_SECS = RENDER_QUANTUM / RENDER_SAMPLE_RATE;

const at = (secs: number) => ({
  at: secs,
  cmd: { t: "session.rewind" } as const,
});

describe("what a render refuses before it builds a context", () => {
  it("refuses a length that is not a positive number of seconds", async () => {
    await expect(renderOffline({ secs: 0, envelopes: [] })).rejects.toThrow(/positive length/u);
    await expect(renderOffline({ secs: Number.NaN, envelopes: [] })).rejects.toThrow(
      /positive length/u,
    );
  });

  it("refuses a positive length that rounds to no samples at all", async () => {
    await expect(
      renderOffline({ secs: 1 / (RENDER_SAMPLE_RATE * 4), envelopes: [] }),
    ).rejects.toThrow(/shorter than one sample/u);
  });

  it("refuses a head that would drop the whole render", async () => {
    await expect(renderOffline({ secs: 1, fromSecs: 1, envelopes: [] })).rejects.toThrow(
      /drops the whole/u,
    );
  });

  it("refuses a fade that is not a length", async () => {
    await expect(renderOffline({ secs: 1, fadeInSecs: -1, envelopes: [] })).rejects.toThrow(
      /fade in/u,
    );
  });

  it("refuses an envelope the render would never reach", async () => {
    await expect(renderOffline({ secs: 1, envelopes: [at(1)] })).rejects.toThrow(/past the/u);
  });
});

describe("where the pump stops a render", () => {
  it("stops on the quantum boundary at or after a scheduled envelope", () => {
    const { stops } = renderStops([at(0.1)], [], 1);
    expect(stops).toEqual([Math.ceil(0.1 / QUANTUM_SECS) * QUANTUM_SECS]);
  });

  it("needs no stop for what is due at the start", () => {
    expect(renderStops([at(0), { t: "session.rewind" }], [], 1).stops).toEqual([]);
  });

  it("pumps everything due inside one quantum at the same stop", () => {
    expect(renderStops([at(0.1), at(0.1 + QUANTUM_SECS / 4)], [], 1).stops).toHaveLength(1);
  });

  it("re-arms the lanes at the live re-arm cadence, because no interval fires offline", () => {
    expect(renderStops([], [], 3 * AUTOMATION_REARM_SECS).stops).toEqual([
      AUTOMATION_REARM_SECS,
      2 * AUTOMATION_REARM_SECS,
    ]);
  });

  it("owes one probe per ask, and none past the end, which the final probe covers", () => {
    const { stops, probesAt } = renderStops([], [0.5, 0.5, 2], 1);
    const stop = Math.ceil(0.5 / QUANTUM_SECS) * QUANTUM_SECS;
    expect(stops).toEqual([stop]);
    expect([...probesAt]).toEqual([[stop, 2]]);
  });

  it("refuses a scheduled envelope at or past the end", () => {
    expect(() => renderStops([at(1)], [], 1)).toThrow(/past the 1s render/u);
  });
});

/**
 * The harness measures itself: every report is two readings of the wall clock against the
 * render's own, and that arithmetic must never produce a wall clock running backwards.
 */
describe("what the pump reports while it renders", () => {
  it("reports rendered seconds against wall seconds", () => {
    expect(renderProgress(600, 12, 1000, 3500)).toEqual({
      renderedSecs: 12,
      totalSecs: 600,
      wallSecs: 2.5,
    });
  });

  it("never reports a wall clock that ran backwards", () => {
    expect(renderProgress(600, 12, 3500, 1000).wallSecs).toBe(0);
  });
});

/**
 * The fake host as the offline context a render constructs, counting the reporters told to stop
 * (a removed source's) and the suspensions asked of it. Its render never starts: the cases here
 * throw before it would.
 */
function offlineHost() {
  const host = hostContext();
  let disposed = 0;
  class CountedReporter extends host.Reporter {
    constructor() {
      super();
      const post = this.port.postMessage;
      this.port.postMessage = (message) => {
        if (message !== null && "t" in message && message.t === "dispose") disposed += 1;
        post(message);
      };
    }
  }
  vi.stubGlobal("AudioWorkletNode", CountedReporter);
  const suspend = vi.fn(() => new Promise<void>(() => {}));
  Object.assign(host.context, {
    audioWorklet: { addModule: () => Promise.resolve() },
    suspend,
    resume: () => Promise.resolve(),
    startRendering: () => new Promise<AudioBuffer>(() => {}),
  });
  vi.stubGlobal(
    "OfflineAudioContext",
    // A constructor that answers the fake: `new` hands back the object a constructor returns.
    function OfflineHost() {
      return host.context;
    },
  );
  return { suspend, disposed: () => disposed };
}

describe("a render whose input throws before it starts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("releases every source it built, and leaves no stop waiting on a render that never runs", async () => {
    const { suspend, disposed } = offlineHost();
    await expect(
      renderOffline({
        secs: 1,
        envelopes: [
          { t: "source.add", source: "a", name: "A" },
          { t: "source.load", source: "a", ref: { gen: "sine" } },
          at(0.5),
          // oxlint-disable-next-line no-unsafe-type-assertion -- the bad input is the case
          { t: "no.such.command" } as unknown as Command,
        ],
      }),
    ).rejects.toThrow(/unknown command: no.such.command/u);
    expect(disposed()).toBe(1);
    expect(suspend).not.toHaveBeenCalled();
  });
});

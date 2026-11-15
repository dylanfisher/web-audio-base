/**
 * @role The audio-thread half of a source's transport, driven in Node: when a plan starts and
 *   when it runs out, each reported once at the instant the plan gives it.
 * @instead The main-thread half that posts the plans → src/audio/source.ts. Nothing here renders
 *   audio: the processor produces silence and its output is the messages it posts.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { Reported, SourcePlan } from "../sourceReporter";

/** The clock the processor reads. A worklet's `currentTime` is a global, so a test moves this. */
let clock = 0;
let Registered: new () => {
  process: () => boolean;
  port: {
    postMessage: (message: unknown) => void;
    listeners: ((event: { data: unknown }) => void)[];
  };
};

/**
 * A worklet is its own module graph: `AudioWorkletProcessor`, `registerProcessor` and
 * `currentTime` are globals the browser supplies. Standing them up here is what lets the real
 * file, rather than a second copy of its arithmetic, be driven from Node.
 */
beforeAll(async () => {
  Object.defineProperty(globalThis, "currentTime", { get: () => clock, configurable: true });
  Object.assign(globalThis, {
    AudioWorkletProcessor: class {
      port = {
        listeners: [] as ((event: { data: unknown }) => void)[],
        addEventListener(_type: string, next: (event: { data: unknown }) => void) {
          this.listeners.push(next);
        },
        start: () => {},
        postMessage: (_message: unknown) => {},
      };
    },
    registerProcessor: (_name: string, ctor: typeof Registered) => {
      Registered = ctor;
    },
  });
  await import("./source-reporter.js");
});

/** One processor on the stubbed thread, its posts collected, driven a block at a time. */
function reporter() {
  const posted: unknown[] = [];
  const instance = new Registered();
  instance.port.postMessage = (message) => {
    posted.push(message);
  };
  const send = (data: unknown) => {
    for (const listener of instance.port.listeners) listener({ data });
  };
  return {
    posted,
    plan: (partial: Partial<SourcePlan> = {}) => {
      send({ id: 1, startTime: 1, offset: 0.5, endsAt: 3, ...partial } satisfies SourcePlan);
    },
    send,
    /** Run one render block whose start is `when` on the audio clock; answers whether it keeps going. */
    at: (when: number) => {
      clock = when;
      return instance.process();
    },
  };
}

describe("the source reporter", () => {
  it("reports nothing before the plan's own start", () => {
    const { posted, plan, at } = reporter();
    at(0);
    plan();
    at(0.5);
    expect(posted).toEqual([]);
  });

  it("reports the start once, at the plan's instant rather than the block's", () => {
    const { posted, plan, at } = reporter();
    plan();
    at(1.002);
    at(1.005);
    expect(posted).toEqual([{ t: "started", id: 1, at: 1, offset: 0.5 }] satisfies Reported[]);
  });

  it("reports the end once, at the instant the buffer runs out, and lets the plan go", () => {
    const { posted, plan, at } = reporter();
    plan();
    at(1);
    at(3.001);
    at(3.01);
    expect(posted).toEqual([
      { t: "started", id: 1, at: 1, offset: 0.5 },
      { t: "ended", id: 1, at: 3 },
    ] satisfies Reported[]);
  });

  it("reports a start before its end when one block holds both", () => {
    const { posted, plan, at } = reporter();
    plan({ startTime: 1, endsAt: 1.001 });
    at(1.002);
    expect(posted).toMatchObject([{ t: "started" }, { t: "ended" }]);
  });
});

describe("the source reporter between plans", () => {
  it("forgets the plan a null takes away, and counts a new plan from nothing", () => {
    const { posted, plan, send, at } = reporter();
    plan();
    at(1);
    send(null);
    at(4);
    plan({ id: 2, startTime: 5, endsAt: 6 });
    at(5);
    expect(posted).toEqual([
      { t: "started", id: 1, at: 1, offset: 0.5 },
      { t: "started", id: 2, at: 5, offset: 0.5 },
    ] satisfies Reported[]);
  });

  it("stops processing once its voice is gone, so the node can be collected", () => {
    const { posted, plan, send, at } = reporter();
    plan();
    expect(at(0)).toBe(true);
    send({ t: "dispose" });
    expect(at(1)).toBe(false);
    expect(posted).toEqual([]);
  });

  it("echoes a sync token once every message before it has arrived", () => {
    const { posted, send } = reporter();
    send({ t: "sync", token: 7 });
    expect(posted).toEqual([{ t: "synced", token: 7 }]);
  });
});

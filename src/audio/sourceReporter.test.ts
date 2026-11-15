import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSourceReporter, type Reported } from "./sourceReporter";

/** A reporter node whose port the test holds: what it was posted, and a way to answer. */
function node() {
  const posted: unknown[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | null = null;
  const state = { closed: false, disconnected: false };
  const fake = {
    port: {
      addEventListener: (_type: string, next: (event: MessageEvent<unknown>) => void) => {
        listener = next;
      },
      removeEventListener: () => {
        listener = null;
      },
      start: () => {},
      postMessage: (message: unknown) => posted.push(message),
      close: () => {
        state.closed = true;
      },
    },
    disconnect: () => {
      state.disconnected = true;
    },
  };
  const answer = (data: unknown) => {
    // oxlint-disable-next-line no-unsafe-type-assertion -- the reader reads only `data`
    listener?.({ data } as MessageEvent<unknown>);
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- only the port and disconnect are used
  return { reporter: fake as unknown as AudioWorkletNode, posted, answer, state };
}

/** The token a sync posted, read off the message the port was handed. */
function tokenOf(message: unknown): number {
  if (
    typeof message === "object" &&
    message !== null &&
    "token" in message &&
    typeof message.token === "number"
  ) {
    return message.token;
  }
  throw new Error("that message carries no sync token");
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the source reporter's port", () => {
  it("hands every report to the reader and posts plans down unchanged", () => {
    const { reporter, posted, answer } = node();
    const heard: Reported[] = [];
    const port = createSourceReporter(reporter, (message) => {
      heard.push(message);
    });
    port.post({ id: 1, startTime: 1, offset: 0, endsAt: 2 });
    port.post(null);
    answer({ t: "started", id: 1, at: 1, offset: 0 });
    expect(posted).toEqual([{ id: 1, startTime: 1, offset: 0, endsAt: 2 }, null]);
    expect(heard).toEqual([{ t: "started", id: 1, at: 1, offset: 0 }]);
  });

  it("resolves a sync when its own token comes back, and never hands the echo to the reader", async () => {
    const { reporter, posted, answer } = node();
    const heard: Reported[] = [];
    const port = createSourceReporter(reporter, (message) => {
      heard.push(message);
    });
    let synced = false;
    const sync = port.sync().finally(() => {
      synced = true;
    });
    answer({ t: "synced", token: 99 });
    await Promise.resolve();
    expect(synced).toBe(false);
    answer({ t: "synced", token: tokenOf(posted[0]) });
    await sync;
    expect(synced).toBe(true);
    expect(heard).toEqual([]);
  });

  it("refuses a sync the processor never answers", async () => {
    const { reporter } = node();
    const port = createSourceReporter(reporter, () => {});
    const sync = port.sync();
    vi.advanceTimersByTime(5_000);
    await expect(sync).rejects.toThrow(/did not acknowledge sync/u);
  });

  it("closes the port, lets the node go and forgets every pending sync on dispose", () => {
    const { reporter, state } = node();
    const port = createSourceReporter(reporter, () => {});
    void port.sync();
    port.dispose();
    expect(state).toEqual({ closed: true, disconnected: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the source reporter's dispose", () => {
  it("tells the processor to stop before the port closes", () => {
    const { reporter, posted } = node();
    createSourceReporter(reporter, () => {}).dispose();
    // A processor that went on processing would keep its node alive for the life of the context.
    expect(posted).toEqual([{ t: "dispose" }]);
  });
});

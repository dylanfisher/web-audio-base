/**
 * @role The main-thread end of one source's reporter: the port's messages sorted into what the
 *   voice reads, the plans posted down it, and the sync barrier an offline render drains it with,
 *   a token that comes back once every plan before it has reached the processor and every report
 *   before it has reached this side.
 * @instead The audio-thread half → src/audio/worklets/source-reporter.js. What a report means to
 *   the transport → src/audio/source.ts, which hands this the one reader it has.
 */
// A MessagePort's postMessage has no targetOrigin argument: that parameter belongs to
// window.postMessage, which this file never calls. The rule cannot tell the two apart.
// oxlint-disable unicorn/require-post-message-target-origin

/**
 * What the main thread posts: the plan a source plays to, or null when it halts. The processor
 * reads the same four fields (worklets/source-reporter.js), which can import nothing, so the
 * shape is written here and read there.
 */
export type SourcePlan = {
  /** Which plan this is; every report echoes it, so a stale one can be dropped. */
  id: number;
  /** When the source starts, on the context clock. */
  startTime: number;
  /** Where in the buffer it starts, in seconds. */
  offset: number;
  /** When the buffer runs out, on the context clock. */
  endsAt: number;
};

/** What the processor posts back. */
export type Reported =
  | { t: "started"; id: number; at: number; offset: number }
  | { t: "ended"; id: number; at: number };

/** How long a sync may go unanswered before the render it barriers is refused. */
const SYNC_TIMEOUT_MS = 5_000;

export type SourceReporter = {
  post(plan: SourcePlan | null): void;
  /** Resolves after the reporter has received every plan and returned every prior report. */
  sync(): Promise<void>;
  /**
   * Tell the processor to stop, close the port and let the node go; every sync still pending is
   * forgotten with it. A processor that went on processing would keep its node alive for the life
   * of the context, so it is told first.
   */
  dispose(): void;
};

// One closure over the port's listener and the syncs pending on it: split, both would be handed
// to helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
export function createSourceReporter(
  reporter: AudioWorkletNode,
  onReport: (message: Reported) => void,
): SourceReporter {
  let nextSyncToken = 0;
  const pendingSyncs = new Map<
    number,
    { done: () => void; timeout: ReturnType<typeof setTimeout> }
  >();

  const listener = (event: MessageEvent<Reported | { t: "synced"; token: number }>) => {
    const message = event.data;
    if (message.t === "synced") {
      const pending = pendingSyncs.get(message.token);
      if (pending === undefined) return;
      pendingSyncs.delete(message.token);
      clearTimeout(pending.timeout);
      pending.done();
      return;
    }
    onReport(message);
  };
  reporter.port.addEventListener("message", listener);
  // addEventListener on a port does not imply start(); assigning onmessage would have.
  reporter.port.start();

  return {
    post: (plan) => {
      reporter.port.postMessage(plan);
    },
    sync: () =>
      new Promise<void>((done, reject) => {
        const token = nextSyncToken++;
        const timeout = setTimeout(() => {
          pendingSyncs.delete(token);
          reject(new Error(`audio reporter did not acknowledge sync ${token}`));
        }, SYNC_TIMEOUT_MS);
        pendingSyncs.set(token, { done, timeout });
        reporter.port.postMessage({ t: "sync", token });
      }),
    dispose: () => {
      reporter.port.postMessage({ t: "dispose" });
      reporter.port.removeEventListener("message", listener);
      reporter.port.close();
      reporter.disconnect();
      for (const pending of pendingSyncs.values()) clearTimeout(pending.timeout);
      pendingSyncs.clear();
    },
  };
}

/**
 * @role The injected clock every scheduling decision reads: live and offline it is
 *   `ctx.currentTime`, and in a test it is a number the test sets.
 */
export type Clock = {
  /** Seconds. Monotonic within a host; the unit every envelope's `at` is stated in. */
  now(): number;
};

/**
 * The clock of a live or offline context. It is not wall time on purpose: a suspended context's
 * clock stands still, so a scheduled envelope waits for audio to be running, and offline
 * `currentTime` is the render timeline, which lets one file of stamped envelopes describe a
 * performance rendered faster than realtime.
 *
 * It lives here rather than in `src/audio` because `Clock` does, and `audio` may not import `app`.
 * It asks for the one member it reads, which every context has and a test can stand in for.
 */
export function contextClock(ctx: { readonly currentTime: number }): Clock {
  return { now: () => ctx.currentTime };
}

/** The test clock: a number you set. Time moves only when a test says so. */
export function manualClock(start = 0): Clock & { set(t: number): void } {
  let t = start;
  return {
    now: () => t,
    set: (next) => {
      t = next;
    },
  };
}
